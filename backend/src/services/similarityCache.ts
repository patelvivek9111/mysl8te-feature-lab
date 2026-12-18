import prisma from '../db/prisma';
import { SimilarityIndex, type CorpusDocument, type SourceType } from '../similarity';

export const CORPUS_PREFIX = 'corpus:';
export const PEER_PREFIX = 'submission:';

const LOAD_BATCH = 200;

// One index per assignment: every reference text plus every extracted submission, including the
// one being analyzed (callers exclude it per analysis). Each use re-reads content fingerprints from
// PostgreSQL and patches the index, so a cached index never serves text the database no longer
// holds, even when another process changed it.
interface Entry {
  index: SimilarityIndex;
  fingerprints: Map<string, string>;
  queue: Promise<unknown>;
}

const entries = new Map<string, Entry>();

function capacity(): number {
  const configured = Number(process.env.SIMILARITY_INDEX_CACHE_SIZE ?? 16);
  return Number.isFinite(configured) ? Math.max(1, Math.floor(configured)) : 16;
}

interface FingerprintRow {
  id: string;
  fp: string;
}

interface DocumentRow extends FingerprintRow {
  title: string;
  type: SourceType;
  text: string;
  url: string | null;
}

async function currentFingerprints(assignmentId: string): Promise<Map<string, string>> {
  const rows = await prisma.$queryRaw<FingerprintRow[]>`
    SELECT ${CORPUS_PREFIX} || c.id AS id,
           md5(c.text) || ':' || md5(c.title || E'\n' || c.author || E'\n' || coalesce(c.source_url, '')) AS fp
      FROM corpus_documents c
    UNION ALL
    SELECT ${PEER_PREFIX} || s.id AS id, md5(d.text_content) || ':' || md5(u.name) AS fp
      FROM submissions s
      JOIN documents d ON d.id = s.document_id
      JOIN users u ON u.id = s.student_id
     WHERE s.assignment_id = ${assignmentId} AND d.text_content IS NOT NULL`;
  return new Map(rows.map((row) => [row.id, row.fp]));
}

async function loadDocuments(ids: string[], assignmentId: string): Promise<DocumentRow[]> {
  const corpusIds = ids.filter((id) => id.startsWith(CORPUS_PREFIX)).map((id) => id.slice(CORPUS_PREFIX.length));
  const peerIds = ids.filter((id) => id.startsWith(PEER_PREFIX)).map((id) => id.slice(PEER_PREFIX.length));
  const rows: DocumentRow[] = [];
  if (corpusIds.length) {
    rows.push(...await prisma.$queryRaw<DocumentRow[]>`
      SELECT ${CORPUS_PREFIX} || c.id AS id,
             md5(c.text) || ':' || md5(c.title || E'\n' || c.author || E'\n' || coalesce(c.source_url, '')) AS fp,
             c.title || ' — ' || c.author AS title, 'REFERENCE' AS type, c.text AS text, c.source_url AS url
        FROM corpus_documents c
       WHERE c.id = ANY(${corpusIds})`);
  }
  if (peerIds.length) {
    rows.push(...await prisma.$queryRaw<DocumentRow[]>`
      SELECT ${PEER_PREFIX} || s.id AS id, md5(d.text_content) || ':' || md5(u.name) AS fp,
             'Another submission by ' || u.name AS title, 'STUDENT_PAPER' AS type, d.text_content AS text, NULL::text AS url
        FROM submissions s
        JOIN documents d ON d.id = s.document_id
        JOIN users u ON u.id = s.student_id
       WHERE s.id = ANY(${peerIds}) AND s.assignment_id = ${assignmentId} AND d.text_content IS NOT NULL`);
  }
  return rows;
}

async function refresh(entry: Entry, assignmentId: string): Promise<void> {
  const current = await currentFingerprints(assignmentId);
  for (const [id, fp] of entry.fingerprints) {
    if (current.get(id) === fp) continue;
    entry.index.remove(id);
    entry.fingerprints.delete(id);
  }
  const missing = [...current.keys()].filter((id) => !entry.fingerprints.has(id));
  for (let offset = 0; offset < missing.length; offset += LOAD_BATCH) {
    for (const row of await loadDocuments(missing.slice(offset, offset + LOAD_BATCH), assignmentId)) {
      const doc: CorpusDocument = { id: row.id, title: row.title, type: row.type, text: row.text, ...(row.url ? { url: row.url } : {}) };
      entry.index.add(doc);
      entry.fingerprints.set(row.id, row.fp);
    }
  }
}

/**
 * Runs `fn` against the assignment's up-to-date index. Calls for the same assignment are
 * serialized so a slower refresh can never overwrite a newer one.
 */
export function withAssignmentIndex<T>(assignmentId: string, fn: (index: SimilarityIndex) => T): Promise<T> {
  let entry = entries.get(assignmentId);
  if (entry) entries.delete(assignmentId);
  else entry = { index: new SimilarityIndex(), fingerprints: new Map(), queue: Promise.resolve() };
  entries.set(assignmentId, entry);
  while (entries.size > capacity()) {
    const oldest = entries.keys().next().value as string;
    entries.delete(oldest);
  }
  const target = entry;
  const run = target.queue.then(async () => {
    await refresh(target, assignmentId);
    return fn(target.index);
  });
  target.queue = run.catch(() => undefined);
  return run;
}

export function similarityIndexCacheStats(): { assignments: number; documents: number } {
  let documents = 0;
  for (const entry of entries.values()) documents += entry.index.size;
  return { assignments: entries.size, documents };
}

export function clearSimilarityIndexCache(): void {
  entries.clear();
}
