import test from 'node:test';
import assert from 'node:assert/strict';
import { seedDemo, DEMO_ACCOUNTS } from './seed';
import prisma from './db/prisma';
import { buildSimilarityReport, resolveOptions, runSimilarity } from './services/similarity';
import { clearSimilarityIndexCache, similarityIndexCacheStats } from './services/similarityCache';
import type { CorpusDocument, SimilarityResult } from './similarity';

const WORDS = 'archive ledger harbor lantern meadow orchard parcel quarry ribbon saddle tavern vessel willow anchor beacon canyon dagger ember falcon garnet hollow island jasper kettle linen marble nectar oyster pepper quiver raven silver timber umber velvet walnut yarrow zephyr'.split(' ');

function words(seed: number, count: number): string {
  let state = seed;
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    out.push(WORDS[state % WORDS.length]);
  }
  return out.join(' ');
}

const SHARED = words(7, 40);

let assignmentId = '';
let studentIds: string[] = [];
const submissionIds: string[] = [];

async function addSubmission(studentIndex: number, version: number, text: string): Promise<string> {
  const document = await prisma.document.create({
    data: { originalFilename: 'cache.txt', storedFilename: `cache-test-${assignmentId}-${version}.txt`, mimeType: 'text/plain', fileSize: text.length, format: 'TXT', processingStatus: 'COMPLETED', textContent: text },
  });
  const submission = await prisma.submission.create({
    data: { assignmentId, studentId: studentIds[studentIndex], documentId: document.id, version },
  });
  submissionIds.push(submission.id);
  return submission.id;
}

// The uncached reference path: a fresh index over everything the database holds, minus the submission.
async function uncached(submissionId: string): Promise<SimilarityResult> {
  const submission = await prisma.submission.findUniqueOrThrow({ where: { id: submissionId }, include: { document: true } });
  const corpus: CorpusDocument[] = (await prisma.corpusDocument.findMany()).map((source) => ({
    id: `corpus:${source.id}`, title: `${source.title} — ${source.author}`, type: 'REFERENCE', text: source.text, ...(source.sourceUrl ? { url: source.sourceUrl } : {}),
  }));
  const peers = await prisma.submission.findMany({ where: { assignmentId, id: { not: submissionId } }, include: { document: true, student: true } });
  for (const peer of peers) {
    if (peer.document.textContent) corpus.push({ id: `submission:${peer.id}`, title: `Another submission by ${peer.student.name}`, type: 'STUDENT_PAPER', text: peer.document.textContent });
  }
  return runSimilarity(submission.document.textContent ?? '', corpus, resolveOptions());
}

function summary(result: SimilarityResult | null) {
  assert.ok(result);
  return {
    overall: result.overallPercent,
    corpusSize: result.algorithm.params.corpusSize,
    sources: result.sources.map((source) => ({ id: source.sourceId, title: source.title, percent: source.percent, passages: source.passages.map((p) => [p.start, p.end, p.sourceStart, p.sourceEnd, p.matchType]) })),
  };
}

test.before(async () => {
  await seedDemo();
  clearSimilarityIndexCache();
  const course = await prisma.course.findFirstOrThrow({ where: { code: 'HIST210' } });
  const teacher = await prisma.user.findUniqueOrThrow({ where: { email: DEMO_ACCOUNTS.teacher.email } });
  const assignment = await prisma.assignment.create({ data: { title: `Cache test ${Date.now()}`, description: 'Temporary', courseId: course.id, createdById: teacher.id, maxScore: 10 } });
  assignmentId = assignment.id;
  studentIds = (await prisma.user.findMany({ where: { email: { in: [DEMO_ACCOUNTS.grace.email, DEMO_ACCOUNTS.alan.email] } }, orderBy: { email: 'asc' } })).map((user) => user.id);
});

test.after(async () => {
  const documents = await prisma.submission.findMany({ where: { assignmentId }, select: { documentId: true } });
  await prisma.similarityPassage.deleteMany({ where: { source: { report: { submission: { assignmentId } } } } });
  await prisma.similaritySource.deleteMany({ where: { report: { submission: { assignmentId } } } });
  await prisma.excludedMatch.deleteMany({ where: { report: { submission: { assignmentId } } } });
  await prisma.similarityReport.deleteMany({ where: { submission: { assignmentId } } });
  await prisma.submission.deleteMany({ where: { assignmentId } });
  await prisma.document.deleteMany({ where: { id: { in: documents.map((d) => d.documentId) } } });
  await prisma.assignment.delete({ where: { id: assignmentId } });
  await prisma.$disconnect();
});

test('cached assignment index matches a fresh index and follows edits, deletions, and new peers', async () => {
  const a = await addSubmission(0, 1, `${words(1, 60)} ${SHARED} ${words(2, 60)}`);
  const b = await addSubmission(1, 1, `${words(3, 50)} ${SHARED} ${words(4, 50)}`);
  const c = await addSubmission(0, 2, words(5, 120));

  assert.deepEqual(summary(await buildSimilarityReport(a)), summary(await uncached(a)));
  assert.equal(summary(await buildSimilarityReport(a)).sources.some((s) => s.id === `submission:${b}`), true);
  const stats = similarityIndexCacheStats();
  assert.ok(stats.assignments >= 1);

  // Edit c so it now copies a's opening; the cached index must see the new text.
  const cDoc = await prisma.submission.findUniqueOrThrow({ where: { id: c } });
  await prisma.document.update({ where: { id: cDoc.documentId }, data: { textContent: `${words(1, 60)} ${words(9, 30)}` } });
  const afterEdit = summary(await buildSimilarityReport(a));
  assert.deepEqual(afterEdit, summary(await uncached(a)));
  assert.equal(afterEdit.sources.some((s) => s.id === `submission:${c}`), true);

  // Remove b's text (e.g. failed re-extraction); it must drop out.
  const bDoc = await prisma.submission.findUniqueOrThrow({ where: { id: b } });
  await prisma.document.update({ where: { id: bDoc.documentId }, data: { textContent: null } });
  const afterRemoval = summary(await buildSimilarityReport(a));
  assert.deepEqual(afterRemoval, summary(await uncached(a)));
  assert.equal(afterRemoval.sources.some((s) => s.id === `submission:${b}`), false);

  // An empty extraction counts as no text, as it did before caching.
  const cText = (await prisma.document.findUniqueOrThrow({ where: { id: cDoc.documentId } })).textContent;
  await prisma.document.update({ where: { id: cDoc.documentId }, data: { textContent: '' } });
  const afterEmpty = summary(await buildSimilarityReport(a));
  assert.deepEqual(afterEmpty, summary(await uncached(a)));
  assert.equal(afterEmpty.sources.some((s) => s.id === `submission:${c}`), false);
  await prisma.document.update({ where: { id: cDoc.documentId }, data: { textContent: cText } });

  // A new peer appears between calls.
  const d = await addSubmission(1, 2, `${words(11, 20)} ${SHARED}`);
  assert.deepEqual(summary(await buildSimilarityReport(a)), summary(await uncached(a)));
  assert.deepEqual(summary(await buildSimilarityReport(d)), summary(await uncached(d)));
});

test('reference edits are picked up and peers from other assignments never leak in', async () => {
  const course = await prisma.course.findFirstOrThrow({ where: { code: 'HIST210' } });
  const other = await prisma.assignment.create({ data: { title: `Cache test other ${Date.now()}`, description: 'Temporary', courseId: course.id, createdById: (await prisma.assignment.findUniqueOrThrow({ where: { id: assignmentId } })).createdById, maxScore: 10 } });
  const otherDocument = await prisma.document.create({ data: { originalFilename: 'other.txt', storedFilename: `cache-test-${other.id}.txt`, mimeType: 'text/plain', fileSize: 1, format: 'TXT', processingStatus: 'COMPLETED', textContent: `${SHARED} ${words(21, 40)}` } });
  const otherSubmission = await prisma.submission.create({ data: { assignmentId: other.id, studentId: studentIds[0], documentId: otherDocument.id } });
  const reference = await prisma.corpusDocument.create({ data: { title: 'Cache test reference', author: 'Lab', license: 'CC0', text: `${words(31, 10)} ${SHARED}` } });
  try {
    const f = await addSubmission(1, 3, `${words(17, 30)} ${SHARED} ${words(19, 30)}`);
    const first = summary(await buildSimilarityReport(f));
    assert.deepEqual(first, summary(await uncached(f)));
    assert.equal(first.sources.some((s) => s.id === `submission:${otherSubmission.id}`), false);
    assert.equal(first.sources.some((s) => s.id === `corpus:${reference.id}`), true);
    assert.equal(summary(await buildSimilarityReport(otherSubmission.id)).sources.some((s) => s.id.startsWith('submission:')), false);

    await prisma.corpusDocument.update({ where: { id: reference.id }, data: { title: 'Renamed reference', sourceUrl: 'https://example.org/renamed' } });
    const renamed = await buildSimilarityReport(f);
    assert.deepEqual(summary(renamed), summary(await uncached(f)));
    const source = renamed?.sources.find((s) => s.sourceId === `corpus:${reference.id}`);
    assert.equal(source?.title, 'Renamed reference — Lab');
    assert.equal(source?.url, 'https://example.org/renamed');

    await prisma.corpusDocument.delete({ where: { id: reference.id } });
    const afterDelete = summary(await buildSimilarityReport(f));
    assert.deepEqual(afterDelete, summary(await uncached(f)));
    assert.equal(afterDelete.sources.some((s) => s.id === `corpus:${reference.id}`), false);
  } finally {
    await prisma.corpusDocument.deleteMany({ where: { id: reference.id } });
    await prisma.similarityPassage.deleteMany({ where: { source: { report: { submissionId: otherSubmission.id } } } });
    await prisma.similaritySource.deleteMany({ where: { report: { submissionId: otherSubmission.id } } });
    await prisma.excludedMatch.deleteMany({ where: { report: { submissionId: otherSubmission.id } } });
    await prisma.similarityReport.deleteMany({ where: { submissionId: otherSubmission.id } });
    await prisma.submission.delete({ where: { id: otherSubmission.id } });
    await prisma.document.delete({ where: { id: otherDocument.id } });
    await prisma.assignment.delete({ where: { id: other.id } });
  }
});

test('the analyzed submission never matches itself and concurrent rebuilds agree', async () => {
  const e = await addSubmission(0, 4, `${SHARED} ${words(13, 80)}`);
  const results = await Promise.all([buildSimilarityReport(e), buildSimilarityReport(e), buildSimilarityReport(e)]);
  const expected = summary(await uncached(e));
  for (const result of results) {
    const view = summary(result);
    assert.deepEqual(view, expected);
    assert.equal(view.sources.some((s) => s.id === `submission:${e}`), false);
  }
  const stored = await prisma.similarityReport.findUniqueOrThrow({ where: { submissionId: e }, include: { sources: { include: { passages: true } } } });
  assert.equal(stored.overallSimilarity, expected.overall);
  for (const source of stored.sources) {
    for (const passage of source.passages) assert.ok(passage.sourceText.length > 0);
  }
});
