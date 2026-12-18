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

## Document scale and feedback export (PERF-2, 2026-12-18)

Command: `cd backend && npm run bench:export -- 500 25`. It builds a 25 MB PDF (300 text pages plus an incompressible 23.6 MB attachment standing in for scanned content) and runs the production extractor on it, then creates a temporary submission (61,253 characters) and drives the real HTTP API: 500 annotations (highlight, underline, strikethrough, point comments, a quarter with comment text), 100 replies, 10 submission loads, and feedback exports. During each cold export it probes `/api/health` every 10 ms and records the event-loop delay histogram. Request logging is silenced. Everything it creates is deleted afterwards. Same environment as above.

| Measurement | Result |
| --- | --- |
| 25 MB / 300-page PDF extraction (`pdftotext` + `pdfinfo`, 1.15M characters) | p50 316 ms, max 361 ms (3 runs) |
| Annotation save, `POST /api/submissions/:id/annotations` (500 sequential) | p50 12.4 ms, p95 18.2 ms, max 23.5 ms |
| Reply save, `POST /api/annotations/:id/comments` (100) | p50 4.7 ms, p95 7.0 ms |
| Submission load with 500 annotations and 100 replies (433 KB JSON, 10 runs) | p50 25 ms, p95 35 ms |
| Feedback export, first after start (spawns the worker) | 492 ms; event-loop delay max 11 ms; health p95 1.0 ms |
| Feedback export, cold render on a warm worker (125 KB PDF) | 178 ms; event-loop delay max 8.5 ms; health max 2.7 ms |
| Feedback export, cache hit (dominated by loading the submission) | 23 ms |
| Feedback export rendered inline (`EXPORT_RENDER_THREADS=0`, the previous behaviour) | 207 ms; event-loop delay max 166 ms; only 3 health probes answered during the render |

How export rendering works now: `backend/src/services/exportRenderer.ts` renders on a pool of worker threads (`EXPORT_RENDER_THREADS`, default 2; `0` renders inline). Each request is authorized and reduced to the viewer's own view (drafts removed for students) before the renderer sees it. Results are cached in memory, keyed by a SHA-256 of that exact view plus the stored original file's path, size, and modification time, so any edit, publish, grade change, or role difference renders again; identical concurrent requests share one render. Limits: at most `threads + EXPORT_RENDER_QUEUE` (default 8) renders admitted at once, counted before the original file is read; more get `503` with `Retry-After: 5`. A render that runs longer than `EXPORT_RENDER_TIMEOUT_MS` (default 30 s) terminates its worker, and a job waiting that long in the queue gets `503`. Worker heap is capped by `EXPORT_RENDER_HEAP_MB` (default 512). The cache holds `EXPORT_CACHE_MB` (default 64), skipping any PDF over a quarter of that. Tests: `backend/src/exportRenderer.test.ts`.

Known limits: the worker heap cap does not cover pdf-lib's ArrayBuffer memory, so a hostile 25 MB PDF is bounded by the upload limit and the timeout rather than the heap cap; there is no per-user share of the render queue; the cache is per process, so several API processes each render once.

## Open

- Concurrent user capacity (multi-user load test).
- Targets for each measurement above.
- Feedback export of a large original PDF (200 embedded pages) on the worker.
