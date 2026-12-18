# Progress

**Last updated**: 2026-12-18  
**Release status**: not accepted

| Area | State |
| --- | --- |
| Branches | Unified on `cursor/academic-review-lab-ba77` (ADR-010). SQLite branch frozen after porting its engines. |
| Persistence | PostgreSQL 16 + Prisma with versioned migrations. |
| Authentication | Opaque bearer tokens stored hashed in `sessions` (12 h absolute, 2 h idle), logout, sign out everywhere, password change with policy that revokes other sessions, failure-based rate limiting (per IP+email and per IP), generic login errors, security headers, 400/413 for bad JSON and uploads. |
| Teacher and student workspaces | Working for the seeded course: upload, review, draft/publish, rubric, annotated feedback PDF download. |
| Document engine | Tested TXT, Markdown, CSV, source, PDF, DOCX, ZIP listing, PNG preview. Other formats are stored or partially handled. |
| Annotations | Text-offset highlight, underline, strikethrough, point comments. Area boxes and freehand strokes on rendered PDF pages (pdftoppm, cached, render-limited) and image uploads, validated server-side. Threaded replies by teacher and submitting student (drafts until publish, row-locked writes with bounded lock waits returning 409, audited deletes), with COMMENT_ADDED notifications written in the same transaction and mark-read / mark-all-read in the UI. Grade publish is one transaction that waits for in-flight replies and announces published draft replies. Page renders are capped per user (429) and the page cache is swept hourly. Page text boxes (FREE_TEXT) with server validation. Boxes can be placed by keyboard (numeric Left/Top/Width/Height); every page mark is listed as text with Show on page; zoom 100-200%; page renders retry on 429/503 using Retry-After; swept cached pages are rendered again. The original PDF is downloaded only when its panel is opened. Not glyph-accurate PDF markup; freehand drawing is pointer-only. |
| Export | Annotated feedback PDF (pdf-lib): grade and rubric summary, numbered annotation list with replies, extracted text with highlight/underline/strikethrough drawn over the anchored characters, original PDF pages (up to 200) with page-positioned marks honouring rotation and crop box. Students get the published view only; exports are audited. Rendered on worker threads with a per-view content-keyed cache, admission limit (503), and timeouts (`docs/evaluations/PERFORMANCE.md`). |
| Similarity | Independent k-gram engine with NEAR matching, exclusions, ranked attribution against reference texts and peer submissions; classmates' names and text redacted for students. Document overlay shows exact/near matches and excluded quotes/bibliography by character offset (teachers and students); teachers change matching options and recalculate (audited). Per-assignment index cache validated against database content hashes (2,000 documents: warm report 17 ms, uncached 370 ms; `docs/evaluations/PERFORMANCE.md`). Not a plagiarism finding, not Turnitin. |
| AI-writing assessment | Experimental signal module, teacher-only (admins read-only, ADR-011), uncertainty band, safeguards, mandatory recorded teacher review. Paraphrase context refreshes when similarity is recalculated; superseded reviews stay in the audit log. 0 of 6 release gates met. |
| Tests (2026-12-18) | Backend 88 unit + 46 integration passed; typecheck clean; frontend build passed, lint clean with warnings fatal; Playwright 13 passed. |
| CI | GitHub Actions on every PR and push to `main`: fresh PostgreSQL 16 database, migrations with drift check, backend typecheck/unit/integration, frontend lint/build, Playwright with report and video artifacts. Green on PR #4. |
| Demo | Local preview at port 5173. No public HTTPS deployment. |
