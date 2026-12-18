# Task Queue

**Last updated**: 2026-12-18 (ANNOT-3b)  
**Branch**: `cursor/academic-review-lab-ba77` (canonical, ADR-010)

DONE means code plus passing automated tests on this branch.

## Done

| Task | Evidence |
| --- | --- |
| Auth, courses, assignments, roster, submissions, draft/publish grades, rubric ratings, notifications list | `src/product.test.ts`, `tests/workflows.spec.ts` |
| Text-anchored highlight, underline, point comments | `tests/workflows.spec.ts` |
| Background processing; extraction for TXT, Markdown, CSV, source, PDF, DOCX, ZIP listing, PNG preview | `src/extract.test.ts`, `src/product.test.ts` |
| UNIFY-1: canonical branch chosen; SQLite branch frozen (ADR-010) | `DECISIONS.md` |
| UNIFY-2: similarity engine ported and wired in (NEAR matches, quote/bibliography exclusions persisted, ranked sources, char-offset passages with source excerpts) | `src/similarity/similarity.test.ts` (27), product test "similarity passages..." |
| UNIFY-3: AI-writing module ported and wired in (uncertainty band, release-gate stage, safeguards, model-version rebuild) | `src/ai-writing/ai-writing.test.ts` (24) |
| UNIFY-4: AI assessment teacher-only; teacher review decision + note endpoint and UI | product test "AI-writing review...", Playwright teacher flow |
| UNIFY-5: versioned Prisma migrations replace `db push`; baseline for old databases; post-deploy drift check | `prisma/migrations`, `scripts/migrate.sh`; verified on fresh, existing, and legacy `db push` databases |
| REVIEW-INT: integration review findings fixed (peer redaction for students, review history in audit log, non-blocking stale rebuild, review race/status checks) | product tests 13-14, `ACCEPTANCE.md` |
| node_modules untracked | commit 0bb6975 |
| PORT-PDF: annotated feedback PDF replaces the text transcript (text marks over character ranges, original PDF pages with rotation-aware page marks, 200-page cap, drafts hidden from students, audited); annotation input validation; independent review findings fixed | `src/services/pdfExport.test.ts` (13), product tests 26-27, `tests/workflows.spec.ts` download check |
| REVIEW-INT-2: excluded-region offsets (migration + boot backfill), document overlay of exact/near matches and exclusions, teacher matching-options form with strict validation and audit, AI paraphrase refresh on recalculation with review history, row-locked AI rebuilds and advisory-locked report rebuilds, admin policy (ADR-011); independent review findings fixed | product tests 22-23 and 26, `tests/similarity.spec.ts` (2) |
| ANNOT-2: reply threads (teacher + submitting student, nested, drafts until publish, row-locked create/delete, audited), notification mark-read and mark-all-read UI, strikethrough tool, area and freehand markup on rendered PDF/image pages (`/api/documents/:id/pages/:n`, render semaphore, 2000 px cap), validated stroke data and annotation input, threaded replies in the PDF export; independent review findings fixed | `src/annotations.test.ts` (5), `src/services/annotationInput.test.ts` (6), `tests/annotations.spec.ts` (2) |
| CI-1: GitHub Actions (`.github/workflows/ci.yml`) on PRs, pushes to `main`, and manual dispatch: PostgreSQL 16 service on a fresh database, poppler-utils, migrations with drift check, backend typecheck + unit + integration, frontend lint (warnings fatal) + production build, Playwright with report and video artifacts. Review effect lint warnings fixed (stable `reload`, derived preview URL, stale-response guard, preview retry); independent review had no high/medium findings | GitHub Actions runs 44407109320 and 44409427082 on PR #4 |
| PERF-1: per-assignment cached similarity index (port of the SQLite branch's incremental `SimilarityIndex` use) validated on every use against PostgreSQL-generated `content_hash` columns, serialized refreshes, LRU cap; O(s log s) overlay sweep; 2,000-document benchmark (warm report 17 ms vs 370 ms uncached); independent review findings fixed | `src/similarityCache.test.ts` (3), `npm run bench:similarity`, `docs/evaluations/PERFORMANCE.md` |
| PERF-2: feedback PDF export rendered on a worker-thread pool (inline render blocked the event loop 166 ms; on the worker max 8.5 ms) with a per-view content-keyed LRU cache (hit 23 ms), shared in-flight renders, admission limit before file reads (503 + Retry-After), render and queue timeouts, worker heap cap; benchmark for 25 MB PDF extraction (316 ms) and a 500-annotation document (save p50 12 ms, load p50 25 ms); independent review findings fixed | `src/exportRenderer.test.ts` (5), `npm run bench:export`, `docs/evaluations/PERFORMANCE.md` |
| ANNOT-3a: thread and publish consistency: bounded row-lock waits (`THREAD_LOCK_TIMEOUT_MS`) with lock timeouts and deadlocks returning 409 and transaction/pool timeouts 503; COMMENT_ADDED notifications written in the comment transaction; grade save/publish in one transaction that row-locks the submission's annotations (a teacher reply racing publish can no longer stay a hidden draft on published feedback) and announces published draft replies; per-user page-render cap (`PAGE_RENDER_PER_USER`, 429 + Retry-After); page cache sweep at boot and hourly (renders of removed documents, stale temp files, LRU above `PAGE_CACHE_MB`); concurrency tests for reply/delete/publish; independent review findings fixed | `src/annotations.test.ts` (8), `src/services/pageImage.test.ts` (4), `src/services/dbErrors.test.ts` (3) |
| ANNOT-3b: page text boxes (FREE_TEXT tool, server validation: box inside a drawable page and non-empty text), keyboard box entry (Left/Top/Width/Height fields with drafts and a size-limit note), accessible list of page marks with Show on page, zoom 100-200%, page-render 429/503 auto-retry using Retry-After plus manual Try again, save 409/429/503 messages that keep pending markup, original PDF fetched only when its panel opens (with failure state); swept cached page re-rendered once instead of 404; `isLockConflict` matches only the SQLSTATE; ORM-statement lock timeout tested as 409; JSON error responses drop file headers; independent review (2 rounds) has no high/medium left | `src/annotations.test.ts` (10), `src/services/dbErrors.test.ts` (4), `tests/annotations.spec.ts` (3) |
| PORT-SEC: revocable hashed sessions, logout/logout-all, password change + policy, login and password-change rate limiting, enumeration-safe login, security headers, JSON/upload size errors, Account UI; independent review findings fixed | `src/auth.test.ts` (11), `src/services/authPolicy.test.ts` (10), `tests/auth.spec.ts` (3) |

## Ready (priority order)

1. **FMT-1** Format matrix expansion only with passing tests: ODT, XLSX/PPTX text, OCR (tesseract), Office-to-PDF (LibreOffice).
2. **E5** Turnitin-style match groups (not cited/quoted, missing quotations, missing citation) on top of quote/citation detection.
3. **G2** Institution isolation tests and admin UI.
4. **PERF-3** Concurrent-user load test (e.g. autocannon or k6 against login, submission load, annotation save, export) and written performance targets in `docs/evaluations/PERFORMANCE.md`; export benchmark with a 200-page original PDF; low items from the PERF-2 review (per-user share of the export queue, page-count/size precheck before pdf-lib loads an original, deterministic stall hook for the busy/timeout tests); optional from the PERF-1 review: one shared reference-corpus index, cache sized by documents.
5. **SEC-2** Security review report: authorization matrix tests, upload fuzzing, dependency audit, pin GitHub Actions to commit SHAs with Dependabot updates. Independent review recorded in `ACCEPTANCE.md`.
6. **SEC-3** Auth follow-ups from the PORT-SEC review: distributed per-account brute-force protection without enabling lockout DoS (progressive delay), shared rate-limit store for multi-instance deploys, optional MFA, admin-driven password reset.
7. **REVIEW-INT-3** Low findings from the ANNOT-3b review: the `createApp` test hook could be honoured only when `NODE_ENV=test`; first keyboard edit rounds the other box sides to 0.1%. Low findings from the REVIEW-INT-2 review: hold one per-submission lock across the report rebuild and AI refresh so two overlapping recalculations cannot leave them out of step; retry the first AI assessment insert on a unique-key race; keyboard navigation between similarity marks (roving tabindex or next-match button); version exclusion rules with `ALGORITHM_VERSION`.

## Blocked

| Task | Blocker |
| --- | --- |
| Validate AI-writing assessment against release gates | Needs an independent, consented labeled dataset (`BLOCKERS.md`) |
| Internet/publication source corpus for similarity | No licensed index; only reference texts and peer submissions |
| Hosted HTTPS deployment | Not authorized |

## Do not restart

Do not rebuild the schema, the research docs, or a second app. Do not commit to the frozen SQLite branch. `main` stays untouched until a reviewed merge.
