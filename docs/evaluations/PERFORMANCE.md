# Performance Measurements

Measured numbers only. Targets that have no measurement yet are listed as open.

## Similarity report generation (PERF-1, 2026-12-18)

Command: `cd backend && npm run bench:similarity -- 2000 500`. It creates a temporary assignment with 2,000 peer submissions of 500 synthetic words each (1M words; every 50th document shares an 80-word passage), times the paths below, and deletes everything it created.

Environment: Cloud Agent VM, 4 vCPU, Node 22.24, PostgreSQL 16.16 on the same host.

| Path | Time |
| --- | --- |
| Uncached: fetch every reference and peer text, build a fresh index, analyze (no report write) | 370 ms |
| Cached, cold: first report for the assignment (fingerprint query, load all texts, index, analyze, write report) | 353 ms |
| Cached, warm: next report (fingerprint query, analyze, write report) | 17 ms |
| Cached, one new peer since the last report | 25 ms |

Both paths returned the same overall percentage and sources. Process RSS after the run: about 460 MB.

How the cache stays correct: `backend/src/services/similarityCache.ts` keeps one `SimilarityIndex` per assignment (references plus every extracted submission; the analyzed submission is excluded per call). Before each use it reads `content_hash` columns that PostgreSQL generates on write (migration `20261218170000_content_hashes`) plus a hash of each student's name, removes changed or deleted documents, and loads only new ones. Refreshes for one assignment are serialized. The cache holds at most `SIMILARITY_INDEX_CACHE_SIZE` assignments (default 16, least recently used evicted). Because validation reads the database every time, several API or worker processes can each hold a cache without serving stale text. Equivalence with the uncached engine is checked by `backend/src/similarityCache.test.ts`.

Known costs: each cached assignment holds its own copy of the reference corpus; removed documents keep their postings until the index compacts (more than 64 dead and more dead than live). The migration rewrites `documents` and `corpus_documents` once to fill `content_hash`.

## Similarity overlay rendering

`renderSimilarityPieces` in `frontend/src/App.tsx` sweeps span boundaries with a rank heap: O(s log s) for s passages and exclusions (previously O(s²)). A randomized comparison of 3,000 reports against the previous implementation produced identical output.

## Open

- 25 MB PDF extraction time.
- Annotation save latency and a 500-annotation document (load, render, export).
- Annotated PDF export still renders on the request thread.
- Concurrent user capacity.
- Targets for each of the above.
