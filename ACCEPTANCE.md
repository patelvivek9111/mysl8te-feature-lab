# Final Acceptance Criteria

**Current verdict (2026-12-18): NOT RELEASE READY.**

Working and tested: instructor/student login, course and assignment pages, student upload, background text extraction for TXT/PDF/DOCX, draft grades and annotations hidden from the author and from other students, publish, independent k-gram similarity (NEAR matches, quote/bibliography exclusions, ranked attribution) with classmates' names and text redacted for students, experimental AI-writing signals that are teacher-only with a mandatory recorded review, versioned Prisma migrations, revocable server-side sessions (logout, sign out everywhere, idle and absolute expiry), login and password-change rate limiting, password policy, annotated feedback PDF export (grade, rubric, numbered annotations with replies, text marks drawn over their character ranges, original PDF pages with page-positioned marks; drafts hidden from students), threaded teacher/student replies on annotations with notifications and mark-read controls, text strikethrough, area boxes and freehand drawing on rendered PDF/image pages, and Playwright coverage of the teacher-publish, AI-review, student-upload, PDF-download, reply-thread, page-drawing, and account/session paths.

Not accepted yet: hosted URL, full format matrix, glyph-accurate PDF annotations, FREE_TEXT boxes in the UI, keyboard-operable drawing tools, zoom, glyph-accurate marks on original PDF pages for text-anchored annotations (they are drawn on the extracted text instead), distributed (multi-IP) per-account brute-force protection and MFA, real-world AI or similarity benchmarks, concurrent-user capacity and performance targets, and a full independent security sign-off.

## Independent reviews

- **2026-12-18, thread locking and page cache review** (read-only subagents `bc-8a16b849-f984-59f2-913f-ac94ca84c37f`, re-review `bc-fabe97ba-7fc8-5e28-80f2-d1344549573e`, scope: ANNOT-3a commits). No high findings; no lock-order cycle between publish (annotations locked by id), reply, and delete; no draft or peer leakage. Fixed in the same run: lock timeouts raised by ORM statements (not raw queries) still returned 500 (medium; now recognised from the error message, plus P2034); P2028 and P2024 reported as a feedback conflict (now 503); touching page mtime on every view defeated ETag 304s; a page swept between lookup and send returned 500; client aborts logged as errors; tests counted unrelated lock waiters. Re-review: no high or medium findings. Open (low, ANNOT-3b): re-render a swept page instead of 404; ORM lock-timeout integration test; SQLSTATE-only message match.
- **2026-12-18, off-thread export renderer review** (read-only subagents `bc-44270248-562c-5169-90a1-52fb9623b2d2`, re-review `bc-3e40c131-c9e4-56d8-a112-c15299dad28e`, scope: PERF-2 commits). No high findings; authorization runs before the cache and the cache key covers every field the renderer prints, so no draft or peer content can reach another viewer. Fixed in the same run: the original PDF was read before the busy check (medium; capacity is now reserved first); a timed-out worker could receive the next job; queue limit 0 disabled exports; shutdown did not stop the pool; unbounded queue wait; unchecked buffer transfer in the worker; a PDF without original pages could be cached after a failed read; a failed worker spawn left a dead job queued; tests restored fixed config values and left audit rows. Re-review: no high or medium findings. Open (low): pdf-lib ArrayBuffer memory is outside the worker heap cap; no per-user queue share; busy and timeout tests depend on timing.

- **2026-12-18, similarity index cache review** (read-only subagents `bc-740e34b5-2f90-589f-9d31-a8435356c16e`, re-review `bc-0bb9b8ec-1af9-5f76-bfd1-43c4f973bd74`, scope: PERF-1 commits). No high findings; results identical to the uncached engine, no self-matching, no cross-assignment leakage. Fixed in the same run: every warm call hashed the whole corpus in PostgreSQL (medium; now generated `content_hash` columns); removed documents kept their text; empty peer texts were indexed; `corpusSize` counted the analyzed submission; benchmark labels; tests for reference edits, isolation, and empty text. Re-review: no high or medium findings. Open (low): reference corpus copied per cached assignment; table rewrite when the migration first runs.
- **2026-11-18, CI workflow and Review effect review** (read-only subagent `bc-7e3a8ac1-04a6-50c2-8962-ceb7f32143fd`, scope: CI-1 commits). No high or medium findings; workflow permissions are read-only and use no secrets. Fixed in the same run: a late response for the previous submission could refill the grade form after switching; a failed preview fetch was never retried; the CI frontend build ran in development mode; consecutive pushes to `main` cancelled each other's runs. Open (low, SEC-2): pin actions to commit SHAs.

- **2026-11-18, annotation threads and page markup review** (read-only subagent `bc-dbf472d5-2806-5b90-b293-e982eaf26b48`, scope: ANNOT-2 commits). No high findings and no draft or peer leakage (comments, notifications, page images, export). Fixed in the same run: unbounded concurrent `pdftoppm` renders and oversized page bitmaps (now a render semaphore and a 2000 px cap from the `pdfinfo` page size); annotation deletes removed student replies without an audit record (now audited in the same transaction); reply/delete races could orphan replies, bypass the author 409, or exceed the 200-reply cap (now row-locked on the annotation); drawing view hid the original PDF (now a collapsible original preview); author deletes skipped enrollment; publish overwrote earlier `publishedAt`; pointer and point-cap bugs. Re-review confirmed no high or medium issues. Open (low, ANNOT-3): notification writes outside the transaction, lock-wait timeouts surface as 500, per-user render queue fairness, lazy-load of the original PDF, page-cache eviction, keyboard drawing.
- **2026-11-18, similarity overlay and paraphrase refresh review** (read-only subagent `bc-b50276f1-a160-5ac4-b0a5-e61fdd88f874`, scope: REVIEW-INT-2 commits). No high findings and no leakage to students. Fixed in the same run, with regression tests: the boot backfill re-matched old reports and could clear teacher reviews (now rewrites only excluded rows from text and stored options); a teacher review racing an AI rebuild could be overwritten with a 200 (now row-locked; the blocked review gets 409); overlay allocated one object per character (now an interval sweep); concurrent report rebuilds could hit a unique-key error (advisory lock); marks were mouse-only (screen-reader prefixes); stale layer and annotation capture in the similarity layer; null threshold accepted. Re-review confirmed the fixes. Open (low, REVIEW-INT-3): one lock across report rebuild and AI refresh, first-insert race, keyboard navigation between marks, quadratic sweep on very large span counts.
- **2026-11-18, annotated PDF export review** (read-only subagent `bc-198da071-416f-5d3d-8e49-ba1f0b233426`, scope: PORT-PDF commits). No authorization or leakage findings (drafts, AI signals, and peer data never reach a student export). Fixed in the same run, with regression tests: long unspaced non-Latin runs (CJK, emoji) threw and returned 500 (high); quadratic layout on long words (43 s for one 300k-character word, now 0.2 s); quadratic mark drawing with per-call opacity state (45 s for 50 overlapping marks, now 0.2 s); no page cap on embedded originals (now 200); misleading fallback note; out-of-range page marks silently moved; rotated/cropped pages misplaced marks; unvalidated annotation coordinates (now 400). Re-review confirmed the fixes. Open (low): FREE_DRAW stroke data uncapped (teacher-only); export rendering runs on the request thread (move to a worker or cache in PERF-1).
- **2026-11-18, auth hardening review** (read-only subagent `bc-d607dca5-8092-5343-9e91-a7a25944f53d`, scope: PORT-SEC commits). No high findings. Fixed in the same run, with regression tests: concurrent guesses bypassed the login limit (attempts now counted before hashing); per-IP limit shared by all users behind a proxy (`trust proxy`, Vite `xfwd`, IPv6 /64 keys); no limit on current-password guesses at `/api/auth/password`; synchronous scrypt on the request path; a login racing a password change could keep a session; unindexed purge on every login; E2E restore could lock the demo student. Re-review confirmed the fixes. Open: per-account limit across many IPs (deferred, naive version enables lockout DoS).
- **2026-11-18, integration review** (read-only subagent `bc-bf67e783-5240-5722-8b04-cbdf88f85716`, scope: branch unification commits). No high-severity findings; confirmed AI assessments are never sent to students. Fixed in the same run, with regression tests: classmates' names and excerpts leaked to students via similarity sources (pre-existing); teacher reviews were lost without history on model change (now kept in the audit log); boot-time rebuild blocked startup and overwrote teacher similarity options; migration script misparsed some URLs and hid connection failures (now URL-parsed, fails fast, checks drift); review accepted unfinished assessments and could race the worker (now requires COMPLETED and an optimistic version check). Those open items were closed by REVIEW-INT-2 (ADR-011).

The checklist below is the original bar. Unchecked items remain open.

**Mission**: MySL8TE Feature Lab - Standalone Document Review & Academic Integrity Platform  
**Target**: Production-grade, verifiable, evidence-backed release

---

## 23 Acceptance Gates

The mission is complete when ALL of these criteria are met:

### 1. Standalone Application Deployment ✅
- [x] Application installs from repository reproducibly (CI installs, migrates a fresh database, and runs every suite on each PR: `.github/workflows/ci.yml`)
- [ ] All dependencies documented
- [ ] Environment setup scripts work
- [ ] Application starts without errors
- [ ] Health checks pass

**Verification**: Clean install on fresh environment, startup logs show no errors

### 2. Teacher/Student Workflows 
- [ ] Teacher can create assignments
- [ ] Student can submit documents
- [ ] Teacher can grade submissions
- [ ] Student can view published feedback
- [ ] End-to-end flow works without failures

**Verification**: Computer-use agent completes full workflow, screen recording captured

### 3. Document Format Support
- [ ] All Tier 1 formats verified (PDF, DOCX, DOC, TXT, Markdown)
- [ ] Format detection works correctly
- [ ] Conversion pipeline functional
- [ ] Preview generation works
- [ ] Text extraction accurate

**Verification**: Test file for each format processed successfully, evidence in docs/evidence/

### 4. Annotation Tools Functional
- [ ] All 6 annotation types work (Point, Area, Highlight, Strikeout, Free Draw, Free Text)
- [x] Annotations persist after page refresh (`tests/annotations.spec.ts` reloads and re-checks area and drawing marks)
- [ ] Annotations display correctly at different zoom levels
- [ ] Annotations survive browser close/reopen

**Verification**: Computer-use agent tests each tool, coordinates remain accurate

### 5. Comment System Working
- [x] Comments can be added to annotations (`src/annotations.test.ts`, `tests/annotations.spec.ts`)
- [x] Comment threading works (nested replies in UI and indented in the feedback PDF)
- [x] Replies functional (teacher and student, with notifications)
- [x] Multi-line comments supported (textarea, `white-space: pre-wrap`)
- [x] Author attribution correct (author name and student label on each reply)

**Verification**: Automated tests + visual verification

### 6. Draft/Published Workflow
- [ ] Teacher can save unpublished feedback
- [ ] Student cannot see unpublished feedback
- [ ] Teacher can publish feedback
- [ ] Student sees feedback after publication
- [ ] Timestamps recorded correctly

**Verification**: Permission tests pass, computer-use verification

### 7. Annotation Coordinate Accuracy
- [ ] Annotations remain positioned correctly after zoom
- [ ] Annotations remain positioned correctly after rotation (if supported)
- [ ] Annotations remain positioned correctly across browsers
- [ ] Percentage-based coordinate system working

**Verification**: Visual regression tests, coordinate precision tests

### 8. Export Functionality
- [x] Annotated documents export correctly (PDF; `src/services/pdfExport.test.ts`, product tests "feedback export ...")
- [x] Annotations visible in exported files (pixel checks for text highlights and page marks, including rotated pages)
- [x] Export includes comments (annotation replies, grade feedback, rubric)
- [ ] Original file downloadable

**Verification**: Export each format, verify annotations present

### 9. Grading Workflows
- [ ] Grade entry works
- [ ] Multiple grade types supported
- [ ] Grade calculation correct
- [ ] Grade history maintained
- [ ] Audit trail present

**Verification**: Automated tests, database verification

### 10. Rubric System
- [ ] Rubrics can be created
- [ ] Criteria-based scoring works
- [ ] Auto-calculation functions
- [ ] Rubric feedback saves
- [ ] Rubric exports correctly

**Verification**: Create rubric, grade submission, verify totals

### 11. Similarity Detection Returns Real Results
- [ ] Text extraction working
- [ ] Corpus indexing functional
- [ ] Matching algorithm returns results
- [ ] Source attribution present
- [ ] Similarity percentage calculated

**Verification**: Test with known copied text, verify match detection

### 12. Similarity Filters Work
- [ ] Quote exclusions function
- [ ] Bibliography exclusions work
- [ ] Small match filtering works
- [ ] Manual exclusions apply
- [ ] Recalculation after exclusions correct

**Verification**: Test each exclusion type, verify percentage changes

### 13. Automated Tests Pass
- [x] All unit tests pass (80, CI)
- [x] All integration tests pass (33, CI)
- [x] All E2E tests pass (12 Playwright, CI)
- [ ] Test coverage ≥ 70% for critical paths
- [ ] No flaky tests

**Verification**: `npm test` passes, coverage report generated

### 14. Browser Testing Complete
- [ ] Computer-use agent verifies critical workflows
- [ ] Manual testing on Chromium complete
- [ ] Screen recordings captured
- [ ] Visual regression tests pass
- [ ] No UI blocking bugs

**Verification**: Recordings in docs/evidence/, test report

### 15. Workflow Recordings Exist
- [ ] Document upload workflow recorded
- [ ] Annotation workflow recorded
- [ ] Grading workflow recorded
- [ ] Similarity report workflow recorded
- [ ] Student view workflow recorded

**Verification**: Video files in docs/evidence/recordings/

### 16. Permission Verification
- [ ] Student cannot access unpublished feedback
- [ ] Student cannot modify teacher annotations
- [ ] Teacher cannot access other teacher's assignments (if multi-tenant)
- [ ] Role-based access control working
- [ ] Authorization tests pass

**Verification**: Permission test suite passes, independent verification

### 17. Data Isolation
- [ ] Student A cannot see Student B's submissions
- [ ] Teacher A cannot access Teacher B's courses (if multi-tenant)
- [ ] Database row-level security working
- [ ] No data leakage in API responses

**Verification**: Isolation tests pass, security audit

### 18. Security Review Complete
- [ ] Input validation present
- [ ] SQL injection prevention verified
- [ ] XSS prevention verified
- [ ] File upload security tested
- [ ] Authentication/authorization secure
- [ ] No critical or high-severity vulnerabilities

**Verification**: Security audit report in docs/evaluations/

### 19. Performance Benchmarks
- [x] Document processing time measured (25 MB / 300-page PDF extraction, `npm run bench:export`)
- [x] Annotation save latency measured (500-annotation document: save, reply, load, export; `docs/evaluations/PERFORMANCE.md`)
- [x] Similarity report generation time measured (`docs/evaluations/PERFORMANCE.md`)
- [ ] Concurrent user capacity tested
- [ ] Performance meets targets

**Verification**: Performance report in docs/evaluations/

### 20. Known Limitations Documented
- [ ] Unsupported formats listed
- [ ] Feature differences from Canvas documented
- [ ] Feature differences from Turnitin documented
- [ ] Similarity detection accuracy disclosed
- [ ] Proprietary algorithm differences disclosed

**Verification**: docs/KNOWN_LIMITATIONS.md complete and honest

### 21. No Critical Defects
- [ ] No unresolved critical bugs
- [ ] No unresolved high-severity bugs
- [ ] Medium/low bugs documented
- [ ] Known issues in issue tracker

**Verification**: GitHub issues reviewed, critical/high all resolved

### 22. No Unverified Claims
- [ ] Every "supported format" has test evidence
- [ ] Every "feature complete" has working implementation
- [ ] All performance claims have benchmarks
- [ ] All accuracy claims have evaluation data

**Verification**: Feature parity matrix reviewed, all PASS have evidence

### 23. Demonstration Ready
- [ ] Sample documents available
- [ ] Demo script prepared
- [ ] Full workflow demonstrable
- [ ] Screenshots available
- [ ] Video walkthrough available

**Verification**: Can demonstrate to stakeholder start-to-finish

---

## Additional Requirements

### Original MySL8TE Untouched ✅
- [ ] No modifications to original MySL8TE repository
- [ ] No connections to production MySL8TE database
- [ ] No access to production credentials
- [ ] Standalone deployment verified

**Verification**: Git log shows no commits to original repo

### Documentation Complete
- [ ] README with setup instructions
- [ ] Architecture documentation
- [ ] API documentation
- [ ] Deployment guide
- [ ] Integration readiness assessment

**Verification**: All docs/ files complete

### Integration Contracts Documented
- [ ] Module boundaries defined
- [ ] API contracts specified
- [ ] Data migration considerations documented
- [ ] MySL8TE integration proposal prepared

**Verification**: docs/INTEGRATION_READINESS.md exists

---

## Evidence Package

Final deliverable must include:

### 1. Working Application
- Installable, runnable standalone system
- All dependencies pinned
- Environment setup automated

### 2. Verification Artifacts
- Test reports (unit, integration, E2E)
- Screenshot evidence (docs/evidence/screenshots/)
- Video recordings (docs/evidence/recordings/)
- Playwright traces
- Performance benchmarks
- Security audit report

### 3. Documentation
- Complete architecture (docs/architecture/)
- Feature parity matrix (docs/FEATURE_PARITY_MATRIX.md)
- Format compatibility matrix (docs/FORMAT_COMPATIBILITY_MATRIX.md)
- Known limitations (docs/KNOWN_LIMITATIONS.md)
- Integration readiness (docs/INTEGRATION_READINESS.md)
- API documentation

### 4. Quality Reports
- Test coverage report
- Security scan results
- Performance benchmark results
- Independent code review results

---

## Sign-Off Checklist

Before declaring mission complete:

- [ ] All 23 acceptance gates verified
- [ ] Evidence package complete
- [ ] No workarounds or shortcuts taken
- [ ] All quality gates passed
- [ ] Independent review complete
- [ ] User-facing documentation complete
- [ ] Demonstration successful

---

## Partial Completion

If unable to complete all features:

1. Mark incomplete features as "NOT IMPLEMENTED" with reason
2. Document blockers preventing completion
3. Provide evidence for all completed features
4. Clearly state what works and what doesn't
5. Do not claim completeness without evidence

**Honesty requirement**: Never mark unverified features as complete.

---

**Target**: Full completion of all 23 gates  
**Standard**: Production-grade quality  
**Evidence**: Verifiable, reproducible, honest  
**Timeline**: Complete within authorized execution scope
