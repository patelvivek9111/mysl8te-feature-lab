// Document-scale benchmark against PostgreSQL and the real HTTP API:
//  1. Extraction of a ~25 MB PDF (text pages plus an incompressible attachment) with the production extractor.
//  2. A 500-annotation submission: annotation save latency, reply latency, submission load, and feedback export
//     (cold on a worker, warm from the cache, cold inline), with /api/health probed every 10 ms during each cold
//     export to show whether the event loop stays responsive.
// Everything it creates is deleted afterwards. Request logs are silenced while it runs.
// Usage: npx tsx scripts/bench-export.ts [annotations=500] [pdfMegabytes=25]
import { randomBytes, randomUUID } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import prisma from '../src/db/prisma';
import { createApp } from '../src/app';
import { seedDemo, DEMO_ACCOUNTS } from '../src/seed';
import { extractDocument } from '../src/services/extract';
import { clearExportCache, closeExportRenderer, configureExportRenderer, exportRendererStats } from '../src/services/exportRenderer';

const annotationCount = Math.max(1, Number(process.argv[2] ?? 500));
const pdfBytesTarget = Math.max(1, Number(process.argv[3] ?? 25)) * 1_000_000;

const log = console.log;
console.log = () => {};

const WORDS = 'archive river letter county census harbor ledger parish survey treaty railway mill charter verdict pamphlet sermon journal market quarry orchard'.split(' ');
let state = 7;
function rand(n: number): number {
  state = (state * 1103515245 + 12345) % 2147483648;
  return state % n;
}
const sentence = (words: number) => Array.from({ length: words }, () => WORDS[rand(WORDS.length)]).join(' ');

const ms = (started: bigint) => Number(process.hrtime.bigint() - started) / 1e6;
function summary(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] * 10) / 10;
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}

async function makeLargePdf(file: string): Promise<{ pages: number; bytes: number }> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = 300;
  for (let p = 0; p < pages; p += 1) {
    const page = doc.addPage([612, 792]);
    for (let line = 0; line < 46; line += 1) page.drawText(sentence(11), { x: 54, y: 740 - line * 15, size: 10, font });
  }
  const textOnly = (await doc.save()).byteLength;
  await doc.attach(randomBytes(Math.max(0, pdfBytesTarget - textOnly - 4096)), 'scan-noise.bin', { mimeType: 'application/octet-stream' });
  const bytes = await doc.save();
  await fs.writeFile(file, bytes);
  return { pages, bytes: bytes.byteLength };
}

async function benchExtraction() {
  const file = path.join(os.tmpdir(), `bench-${randomUUID()}.pdf`);
  try {
    const made = await makeLargePdf(file);
    const runs: number[] = [];
    let result = await extractDocument(file, 'PDF');
    for (let i = 0; i < 3; i += 1) {
      const started = process.hrtime.bigint();
      result = await extractDocument(file, 'PDF');
      runs.push(ms(started));
    }
    return { fileMb: Math.round(made.bytes / 1e5) / 10, pages: result.pageCount, textChars: result.text?.length ?? 0, extractMs: summary(runs) };
  } finally {
    await fs.rm(file, { force: true });
  }
}

async function main() {
  await seedDemo();
  const extraction = await benchExtraction();

  const course = await prisma.course.findFirstOrThrow({ where: { code: 'HIST210' } });
  const teacherUser = await prisma.user.findUniqueOrThrow({ where: { email: DEMO_ACCOUNTS.teacher.email } });
  const student = await prisma.user.findUniqueOrThrow({ where: { email: DEMO_ACCOUNTS.grace.email } });
  const text = Array.from({ length: 400 }, (_, i) => `${sentence(20)}.${i % 5 === 4 ? '\n\n' : ' '}`).join('');
  const assignment = await prisma.assignment.create({ data: { title: `Export benchmark ${Date.now()}`, description: 'Temporary', courseId: course.id, createdById: teacherUser.id, maxScore: 10 } });
  const document = await prisma.document.create({
    data: { originalFilename: 'bench.txt', storedFilename: `bench-${randomUUID()}.txt`, mimeType: 'text/plain', fileSize: text.length, format: 'TXT', processingStatus: 'COMPLETED', textContent: text, pageCount: 1 },
  });
  const submission = await prisma.submission.create({ data: { assignmentId: assignment.id, studentId: student.id, documentId: document.id, version: 1, status: 'SUBMITTED' } });
  const server: Server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const createdIds: string[] = [];

  try {
    const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(DEMO_ACCOUNTS.teacher) });
    const { token } = await login.json() as { token: string };
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const post = async (route: string, body: unknown) => {
      const started = process.hrtime.bigint();
      const response = await fetch(`${base}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
      const payload = await response.json() as Record<string, { id: string }>;
      if (response.status !== 201) throw new Error(`${route} answered ${response.status}`);
      return { elapsed: ms(started), payload };
    };

    const saves: number[] = [];
    const types = ['HIGHLIGHT', 'HIGHLIGHT', 'HIGHLIGHT', 'HIGHLIGHT', 'UNDERLINE', 'UNDERLINE', 'STRIKEOUT', 'POINT', 'POINT', 'POINT'];
    for (let i = 0; i < annotationCount; i += 1) {
      const start = rand(text.length - 200);
      const type = types[i % types.length];
      const { elapsed, payload } = await post(`/api/submissions/${submission.id}/annotations`, {
        type,
        anchor: { kind: 'text', start, end: start + 10 + rand(150) },
        content: type === 'POINT' || i % 4 === 0 ? `Comment ${i}: ${sentence(14)}` : undefined,
      });
      saves.push(elapsed);
      createdIds.push(payload.annotation.id);
    }
    const replies: number[] = [];
    for (let i = 0; i < Math.min(100, createdIds.length); i += 1) {
      replies.push((await post(`/api/annotations/${createdIds[i * Math.floor(createdIds.length / Math.min(100, createdIds.length))]}/comments`, { content: `Reply ${i}: ${sentence(10)}` })).elapsed);
    }

    const loads: number[] = [];
    let payloadBytes = 0;
    for (let i = 0; i < 10; i += 1) {
      const started = process.hrtime.bigint();
      const response = await fetch(`${base}/api/submissions/${submission.id}`, { headers });
      payloadBytes = (await response.arrayBuffer()).byteLength;
      loads.push(ms(started));
    }

    const exportOnce = async () => {
      const probes: number[] = [];
      let running = true;
      const probe = (async () => {
        while (running) {
          const started = process.hrtime.bigint();
          await (await fetch(`${base}/api/health`)).arrayBuffer();
          probes.push(ms(started));
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      })();
      const loop = monitorEventLoopDelay({ resolution: 5 });
      loop.enable();
      const started = process.hrtime.bigint();
      const response = await fetch(`${base}/api/submissions/${submission.id}/export`, { headers });
      const bytes = (await response.arrayBuffer()).byteLength;
      const elapsed = ms(started);
      loop.disable();
      running = false;
      await probe;
      if (response.status !== 200) throw new Error(`export answered ${response.status}`);
      return {
        ms: Math.round(elapsed),
        pdfKb: Math.round(bytes / 1024),
        eventLoopDelayMaxMs: Math.round(loop.max / 1e5) / 10,
        healthProbesAnswered: probes.length,
        healthMs: summary(probes),
      };
    };

    await configureExportRenderer({ threads: 2 });
    clearExportCache();
    const workerFirst = await exportOnce();
    clearExportCache();
    const workerCold = await exportOnce();
    const warmStarted = process.hrtime.bigint();
    await (await fetch(`${base}/api/submissions/${submission.id}/export`, { headers })).arrayBuffer();
    const warmMs = ms(warmStarted);
    await configureExportRenderer({ threads: 0 });
    clearExportCache();
    const inlineCold = await exportOnce();

    log(JSON.stringify({
      environment: { cpus: os.cpus().length, node: process.version },
      pdfExtraction: extraction,
      annotations: annotationCount,
      documentChars: text.length,
      annotationSaveMs: summary(saves),
      replySaveMs: summary(replies),
      submissionLoadMs: { ...summary(loads), payloadKb: Math.round(payloadBytes / 1024) },
      export: { workerFirstIncludingStartup: workerFirst, workerCold, warmCacheHitMs: Math.round(warmMs * 10) / 10, inlineCold },
      renderer: exportRendererStats(),
      rssMb: Math.round(process.memoryUsage().rss / 1e6),
    }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await closeExportRenderer();
    const annotationIds = (await prisma.annotation.findMany({ where: { submissionId: submission.id }, select: { id: true } })).map((a) => a.id);
    const commentIds = (await prisma.comment.findMany({ where: { annotationId: { in: annotationIds } }, select: { id: true } })).map((c) => c.id);
    await prisma.comment.deleteMany({ where: { id: { in: commentIds } } });
    await prisma.annotation.deleteMany({ where: { id: { in: annotationIds } } });
    await prisma.auditLog.deleteMany({ where: { entityId: { in: [...annotationIds, ...commentIds, submission.id] } } });
    await prisma.submission.delete({ where: { id: submission.id } });
    await prisma.document.delete({ where: { id: document.id } });
    await prisma.assignment.delete({ where: { id: assignment.id } });
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
