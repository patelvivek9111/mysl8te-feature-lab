import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { promisify } from 'util';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createApp } from './app';
import { seedDemo, DEMO_ACCOUNTS } from './seed';
import { uploadDir } from './services/extract';
import { clearExportCache, closeExportRenderer, configureExportRenderer, exportRendererConfig, exportRendererStats } from './services/exportRenderer';
import prisma from './db/prisma';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

const execFileAsync = promisify(execFile);
let server: Server;
let base = '';
let assignmentId = '';
let documentId = '';
let submissionId = '';
const storedFilename = `export-test-${randomUUID()}.pdf`;
const PAGE_TEXT = ['First original page', 'Second original page', 'Third original page'];
const EXTRACTED = 'The extracted essay text talks about rivers, maps, and the people who drew them.';

async function login(email: string, password: string): Promise<string> {
  const response = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  assert.equal(response.status, 200);
  return (await response.json() as { token: string }).token;
}

async function exportPdf(token: string): Promise<{ status: number; bytes: Buffer; retryAfter: string | null }> {
  const response = await fetch(`${base}/api/submissions/${submissionId}/export`, { headers: { Authorization: `Bearer ${token}` } });
  return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), retryAfter: response.headers.get('retry-after') };
}

async function pdfText(bytes: Buffer): Promise<string> {
  const file = path.join(os.tmpdir(), `export-${randomUUID()}.pdf`);
  await fs.writeFile(file, bytes);
  try {
    return (await execFileAsync('pdftotext', [file, '-'], { encoding: 'utf8' })).stdout;
  } finally {
    await fs.rm(file, { force: true });
  }
}

async function annotate(token: string, body: unknown): Promise<string> {
  const response = await fetch(`${base}/api/submissions/${submissionId}/annotations`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 201);
  return (await response.json() as { annotation: { id: string } }).annotation.id;
}

const delta = (before: ReturnType<typeof exportRendererStats>) => {
  const now = exportRendererStats();
  return { hits: now.hits - before.hits, misses: now.misses - before.misses, shared: now.shared - before.shared, renders: now.renders - before.renders };
};

test.before(async () => {
  await seedDemo();
  const course = await prisma.course.findFirstOrThrow({ where: { code: 'HIST210' } });
  const teacher = await prisma.user.findUniqueOrThrow({ where: { email: DEMO_ACCOUNTS.teacher.email } });
  const student = await prisma.user.findUniqueOrThrow({ where: { email: DEMO_ACCOUNTS.grace.email } });
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const line of PAGE_TEXT) doc.addPage([400, 300]).drawText(line, { x: 30, y: 200, size: 18, font });
  await fs.mkdir(uploadDir(), { recursive: true });
  await fs.writeFile(path.join(uploadDir(), storedFilename), await doc.save());
  const assignment = await prisma.assignment.create({ data: { title: `Export renderer test ${Date.now()}`, description: 'Temporary', courseId: course.id, createdById: teacher.id, maxScore: 10 } });
  assignmentId = assignment.id;
  const document = await prisma.document.create({
    data: { originalFilename: 'maps.pdf', storedFilename, mimeType: 'application/pdf', fileSize: 1, format: 'PDF', processingStatus: 'COMPLETED', textContent: EXTRACTED, pageCount: PAGE_TEXT.length },
  });
  documentId = document.id;
  submissionId = (await prisma.submission.create({ data: { assignmentId, studentId: student.id, documentId, version: 1, status: 'SUBMITTED' } })).id;
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.after(async () => {
  const annotationIds = (await prisma.annotation.findMany({ where: { submissionId }, select: { id: true } })).map((row) => row.id);
  await prisma.auditLog.deleteMany({ where: { entityId: { in: [...annotationIds, submissionId] } } });
  await prisma.notification.deleteMany({ where: { relatedEntityId: { in: [...annotationIds, submissionId] } } });
  await prisma.grade.deleteMany({ where: { submissionId } });
  await prisma.annotation.deleteMany({ where: { submissionId } });
  await prisma.submission.deleteMany({ where: { assignmentId } });
  await prisma.document.deleteMany({ where: { id: documentId } });
  await prisma.assignment.deleteMany({ where: { id: assignmentId } });
  await fs.rm(path.join(uploadDir(), storedFilename), { force: true });
  await new Promise((resolve) => server.close(resolve));
  await closeExportRenderer();
  await prisma.$disconnect();
});

test('exports render on a worker, are cached per exact view, and change when annotations change', async () => {
  const teacher = await login(DEMO_ACCOUNTS.teacher.email, DEMO_ACCOUNTS.teacher.password);
  const grace = await login(DEMO_ACCOUNTS.grace.email, DEMO_ACCOUNTS.grace.password);
  clearExportCache();

  let before = exportRendererStats();
  const first = await exportPdf(teacher);
  assert.equal(first.status, 200);
  assert.equal(first.bytes.subarray(0, 5).toString(), '%PDF-');
  assert.deepEqual(delta(before), { hits: 0, misses: 1, shared: 0, renders: 1 });
  assert.ok(exportRendererStats().workers >= 1, 'rendering used a worker thread');
  const firstText = await pdfText(first.bytes);
  for (const line of PAGE_TEXT) assert.match(firstText, new RegExp(line), 'original pages are embedded through the worker');

  before = exportRendererStats();
  const again = await exportPdf(teacher);
  assert.deepEqual(delta(before), { hits: 1, misses: 0, shared: 0, renders: 0 });
  assert.ok(again.bytes.equals(first.bytes));

  const draft = await annotate(teacher, { type: 'POINT', content: 'Draft note about cartographers', anchor: { kind: 'text', start: 4, end: 13 } });
  before = exportRendererStats();
  const teacherCopy = await exportPdf(teacher);
  assert.equal(delta(before).renders, 1, 'a new annotation invalidates the cached export');
  assert.match(await pdfText(teacherCopy.bytes), /Draft note about cartographers/);

  const studentCopy = await exportPdf(grace);
  assert.equal(studentCopy.status, 200);
  assert.doesNotMatch(await pdfText(studentCopy.bytes), /Draft note about cartographers/);
  assert.ok(studentCopy.bytes.equals(first.bytes), 'with the draft hidden, the student view equals the earlier export of the same content');

  await prisma.annotation.update({ where: { id: draft }, data: { isDraft: false, publishedAt: new Date() } });
  before = exportRendererStats();
  const published = await exportPdf(grace);
  assert.equal(delta(before).renders, 1, 'publishing changes the student view');
  assert.match(await pdfText(published.bytes), /Draft note about cartographers/);

  await prisma.annotation.update({ where: { id: draft }, data: { content: 'Edited note about surveyors' } });
  const edited = await exportPdf(grace);
  const editedText = await pdfText(edited.bytes);
  assert.match(editedText, /Edited note about surveyors/);
  assert.doesNotMatch(editedText, /cartographers/);
  await prisma.annotation.delete({ where: { id: draft } });
});

test('concurrent identical exports share one render', async () => {
  const teacher = await login(DEMO_ACCOUNTS.teacher.email, DEMO_ACCOUNTS.teacher.password);
  clearExportCache();
  const before = exportRendererStats();
  const results = await Promise.all([exportPdf(teacher), exportPdf(teacher), exportPdf(teacher)]);
  assert.ok(results.every((result) => result.status === 200 && result.bytes.equals(results[0].bytes)));
  const change = delta(before);
  assert.equal(change.renders, 1);
  assert.equal(change.hits + change.shared, 2);
});

test('draft grades stay out of the student export, and grade changes produce a new export', async () => {
  const teacher = await login(DEMO_ACCOUNTS.teacher.email, DEMO_ACCOUNTS.teacher.password);
  const grace = await login(DEMO_ACCOUNTS.grace.email, DEMO_ACCOUNTS.grace.password);
  const response = await fetch(`${base}/api/submissions/${submissionId}/grade`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${teacher}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ score: 7, feedback: 'Private draft feedback on the map essay' }),
  });
  assert.equal(response.status, 200);
  assert.match(await pdfText((await exportPdf(teacher)).bytes), /Private draft feedback on the map essay/);
  const hidden = await pdfText((await exportPdf(grace)).bytes);
  assert.doesNotMatch(hidden, /Private draft feedback/);
  assert.match(hidden, /No grade has been released/);

  await prisma.grade.update({ where: { submissionId }, data: { isDraft: false, publishedAt: new Date() } });
  assert.match(await pdfText((await exportPdf(grace)).bytes), /7 \/ 10/);
  await prisma.grade.update({ where: { submissionId }, data: { score: 9 } });
  const before = exportRendererStats();
  assert.match(await pdfText((await exportPdf(grace)).bytes), /9 \/ 10/);
  assert.equal(delta(before).renders, 1);
  await prisma.grade.delete({ where: { submissionId } });
});

test('a full render queue answers 503 with Retry-After, and a stuck render is stopped and recovered from', async () => {
  const teacher = await login(DEMO_ACCOUNTS.teacher.email, DEMO_ACCOUNTS.teacher.password);
  const grace = await login(DEMO_ACCOUNTS.grace.email, DEMO_ACCOUNTS.grace.password);
  const previous = exportRendererConfig();
  const draft = await annotate(teacher, { type: 'POINT', content: 'Draft that makes the two views differ', anchor: { kind: 'text', start: 0, end: 3 } });
  clearExportCache();
  await configureExportRenderer({ threads: 1, queueLimit: 0 });
  try {
    const results = await Promise.all([exportPdf(teacher), exportPdf(grace)]);
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 503], 'one render runs and the other is turned away');
    assert.equal(results.find((result) => result.status === 503)!.retryAfter, '5');
    assert.equal(exportRendererStats().admitted, 0);
  } finally {
    await configureExportRenderer({ threads: previous.threads, queueLimit: previous.queueLimit });
    await prisma.annotation.delete({ where: { id: draft } });
  }

  clearExportCache();
  await configureExportRenderer({ timeoutMs: 1 });
  try {
    assert.equal((await exportPdf(teacher)).status, 500);
  } finally {
    await configureExportRenderer({ timeoutMs: previous.timeoutMs });
  }
  const recovered = await exportPdf(teacher);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.bytes.subarray(0, 5).toString(), '%PDF-');
  assert.equal(exportRendererStats().admitted, 0);
});

test('inline rendering (EXPORT_RENDER_THREADS=0) produces the same document', async () => {
  const teacher = await login(DEMO_ACCOUNTS.teacher.email, DEMO_ACCOUNTS.teacher.password);
  const previous = exportRendererConfig();
  clearExportCache();
  const onWorker = await pdfText((await exportPdf(teacher)).bytes);
  await configureExportRenderer({ threads: 0 });
  try {
    clearExportCache();
    const before = exportRendererStats();
    const inline = await exportPdf(teacher);
    assert.equal(inline.status, 200);
    assert.equal(exportRendererStats().workers, 0);
    assert.equal(delta(before).renders, 1);
    assert.equal(await pdfText(inline.bytes), onWorker);
  } finally {
    await configureExportRenderer({ threads: previous.threads });
  }
});
