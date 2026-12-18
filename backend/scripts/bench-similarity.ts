// Similarity benchmark against PostgreSQL: builds a temporary assignment with N peer submissions,
// then times the uncached path (fetch every text and analyze, without writing a report),
// and full report builds (including the database write) with a cold cached index, a warm cached index, and
// a warm index after one new peer arrives. Everything it creates is deleted afterwards.
// Usage: npx tsx scripts/bench-similarity.ts [documents=2000] [wordsPerDocument=500]
import { randomUUID } from 'crypto';
import prisma from '../src/db/prisma';
import { seedDemo, DEMO_ACCOUNTS } from '../src/seed';
import { buildSimilarityReport, resolveOptions, runSimilarity } from '../src/services/similarity';
import { clearSimilarityIndexCache } from '../src/services/similarityCache';
import type { CorpusDocument } from '../src/similarity';

const documents = Math.max(2, Number(process.argv[2] ?? 2000));
const wordsPerDocument = Math.max(50, Number(process.argv[3] ?? 500));

const VOCABULARY = Array.from({ length: 5000 }, (_, i) => `w${i.toString(36)}`);
let state = 42;
function text(count: number): string {
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    out.push(VOCABULARY[state % VOCABULARY.length]);
  }
  return out.join(' ');
}

async function time<T>(fn: () => Promise<T>): Promise<[number, T]> {
  const started = process.hrtime.bigint();
  const value = await fn();
  return [Number(process.hrtime.bigint() - started) / 1e6, value];
}

async function main() {
  await seedDemo();
  const course = await prisma.course.findFirstOrThrow({ where: { code: 'HIST210' } });
  const teacher = await prisma.user.findUniqueOrThrow({ where: { email: DEMO_ACCOUNTS.teacher.email } });
  const student = await prisma.user.findUniqueOrThrow({ where: { email: DEMO_ACCOUNTS.grace.email } });
  const assignment = await prisma.assignment.create({ data: { title: `Similarity benchmark ${Date.now()}`, description: 'Temporary', courseId: course.id, createdById: teacher.id, maxScore: 10 } });
  const documentIds: string[] = [];
  try {
    const shared = text(80);
    const rows = Array.from({ length: documents }, (_, i) => ({ id: randomUUID(), text: i % 50 === 0 ? `${text(wordsPerDocument / 2)} ${shared} ${text(wordsPerDocument / 2)}` : text(wordsPerDocument) }));
    for (let offset = 0; offset < rows.length; offset += 500) {
      const batch = rows.slice(offset, offset + 500);
      await prisma.document.createMany({ data: batch.map((row) => ({ id: row.id, originalFilename: 'bench.txt', storedFilename: `bench-${row.id}.txt`, mimeType: 'text/plain', fileSize: row.text.length, format: 'TXT' as const, processingStatus: 'COMPLETED' as const, textContent: row.text })) });
      await prisma.submission.createMany({ data: batch.map((row, i) => ({ assignmentId: assignment.id, studentId: student.id, documentId: row.id, version: offset + i + 1 })) });
      documentIds.push(...batch.map((row) => row.id));
    }
    const target = await prisma.submission.findFirstOrThrow({ where: { assignmentId: assignment.id, version: 1 }, include: { document: true } });

    const [uncachedMs, uncached] = await time(async () => {
      const corpus: CorpusDocument[] = (await prisma.corpusDocument.findMany()).map((c) => ({ id: `corpus:${c.id}`, title: c.title, type: 'REFERENCE', text: c.text }));
      const peers = await prisma.submission.findMany({ where: { assignmentId: assignment.id, id: { not: target.id } }, include: { document: true } });
      for (const peer of peers) corpus.push({ id: `submission:${peer.id}`, title: '', type: 'STUDENT_PAPER', text: peer.document.textContent ?? '' });
      return runSimilarity(target.document.textContent ?? '', corpus, resolveOptions());
    });
    clearSimilarityIndexCache();
    const [coldMs, cold] = await time(() => buildSimilarityReport(target.id));
    const [warmMs] = await time(() => buildSimilarityReport(target.id));
    const extraId = randomUUID();
    await prisma.document.create({ data: { id: extraId, originalFilename: 'bench.txt', storedFilename: `bench-${extraId}.txt`, mimeType: 'text/plain', fileSize: 1, format: 'TXT', processingStatus: 'COMPLETED', textContent: text(wordsPerDocument) } });
    documentIds.push(extraId);
    const extra = await prisma.submission.create({ data: { assignmentId: assignment.id, studentId: student.id, documentId: extraId, version: documents + 1 } });
    const [incrementalMs] = await time(() => buildSimilarityReport(extra.id));

    console.log(JSON.stringify({
      documents,
      wordsPerDocument,
      overallPercent: { uncached: uncached.overallPercent, cached: cold?.overallPercent },
      sources: { uncached: uncached.sources.length, cached: cold?.sources.length },
      ms: { uncachedFetchAndAnalyzeNoWrite: Math.round(uncachedMs), coldReport: Math.round(coldMs), warmReport: Math.round(warmMs), newPeerReport: Math.round(incrementalMs) },
      rssMb: Math.round(process.memoryUsage().rss / 1e6),
    }, null, 2));
  } finally {
    await prisma.similarityPassage.deleteMany({ where: { source: { report: { submission: { assignmentId: assignment.id } } } } });
    await prisma.similaritySource.deleteMany({ where: { report: { submission: { assignmentId: assignment.id } } } });
    await prisma.excludedMatch.deleteMany({ where: { report: { submission: { assignmentId: assignment.id } } } });
    await prisma.similarityReport.deleteMany({ where: { submission: { assignmentId: assignment.id } } });
    await prisma.submission.deleteMany({ where: { assignmentId: assignment.id } });
    await prisma.document.deleteMany({ where: { id: { in: documentIds } } });
    await prisma.assignment.delete({ where: { id: assignment.id } });
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
