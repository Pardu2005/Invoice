# SmartDocs — invoice extraction with a human in the loop

An invoice intake tool for an accounts-payable clerk. You upload a PDF, PNG or JPG invoice; a
multimodal LLM extracts the fields; deterministic code checks the numbers, dates, duplicates and
confidence; and the tool gives one of three verdicts. **The LLM only extracts. Deterministic code
verifies. A human always makes the final call.**

---

## The problem in my words

An accounts clerk receives supplier invoices as PDFs and scans and has to key them into a finance
system. The risks are boring and expensive: paying the same invoice twice, missing a maths error
on the page, or trusting a bad OCR read of a blurred scan. An LLM is good at reading messy
documents but it is not trustworthy as an approver: it can hallucinate a number, be fooled by text
printed on the invoice, or be confidently wrong.

So the tool splits the job:

- **LLM (Gemini)** — reads the document and returns structured JSON with per-field confidence and
  the source text it read. It never decides whether the invoice is safe.
- **Deterministic checks (TypeScript)** — validate the schema, re-do the arithmetic in integer
  minor units, check dates/currency, flag low confidence, detect prompt-injection text, and look
  for duplicates in the database.
- **Verdict** — computed from the check results only (`lib/determineVerdict.ts`).
- **Human** — sees the original document beside the extracted fields, sees the reasons in plain
  English, can edit any field (the server re-runs all checks on save), and then explicitly clicks
  Approve or Reject. Nothing is ever auto-approved.

## Questions I asked and questions I'd still ask

Full table in [`QUESTIONS_AND_ASSUMPTIONS.md`](./QUESTIONS_AND_ASSUMPTIONS.md).

Questions I asked before building:

1. What does a "duplicate" mean — same file, or same invoice from the same vendor? (Assumed both
   block; same vendor + same total + same date with a different invoice number is a warning.)
2. What currency and tax formats are in scope? (The starter set is Indian GST invoices in INR with
   CGST/SGST and mixed 12%/18% lines. The code is currency-agnostic ISO 4217 and I tested GBP in
   the automated suite, but the real-document runs are INR/GST only — see the note below.)
3. What is the tolerance for arithmetic? (1 minor unit, to absorb rounding.)
4. How large can uploads be, and which types? (4 MB; PDF/PNG/JPG. Vercel caps request bodies at
   ~4.5 MB.)
5. Who approves, and does a blocked invoice ever get paid? (Single clerk; approving a BLOCKED
   invoice requires typing an explicit override reason that is written to the audit log.)
6. May invoice contents be sent to a third-party LLM? (Demo uses synthetic invoices only. The
   Gemini free tier may use inputs to improve Google products — a real deployment needs a paid
   tier / data-processing review.)

Questions I'd still ask the council:

- What is the real weekly volume, and is there a batch/email intake instead of manual upload?
- Which finance system receives approved invoices, and in what format?
- What retention period applies to stored invoice files and the audit log?
- Are there vendor-master or PO-matching rules that should participate in the checks?
- Should "possible duplicate" block payment or only warn? (Currently warns → NEEDS_REVIEW.)
- What are the accessibility and role requirements for a production rollout (SSO, multiple
  reviewers, segregation of duties)?

## Assumptions I made

- **INR/GST is the real test data**, because every starter invoice is an Indian GST invoice; GBP
  is exercised in the unit/integration tests with a synthetic provider stub only.
- **Verdicts**: `BLOCKED` only for the two hard duplicates (`duplicate-file`,
  `duplicate-vendor-number`); `NEEDS_REVIEW` for any error or warning (including
  `possible-duplicate`, low confidence, extraction failure); `SAFE_TO_APPROVE` only when there are
  no errors, no warnings, and every critical field has confidence ≥ 0.85.
- **Money** is stored as integer minor units; extraction values are compared in minor units with
  `Math.round`, never float equality.
- **Normalisation**: vendor = lowercase, punctuation stripped, whitespace collapsed; invoice
  number = lowercase, leading zeros of each digit run stripped, all non-alphanumerics removed
  (`KS/2026-27/0412` = `ks-2026-27-412` = `ks 2026 27 0412`).
- **Model ID comes only from `LLM_MODEL`**; the app throws a clear error if it is missing (no
  silent fallback to another model). Prompt text is copied verbatim from the frozen reference
  script `scripts/testRealExtraction.ts`.
- **Exact-file duplicates are caught before the LLM call**: re-uploading byte-identical content
  (same SHA-256) returns `BLOCKED` immediately and reuses the earlier extraction for display, so
  the clerk is not billed ~3 minutes of model time for a copy. Other uploads always run a fresh
  extraction.
- **Synthetic data only** in the repo; no real invoices, no personal data.
- **Auth is out of scope** for this take-home; the demo is single-tenant.

## What I built and how to run it

### Stack

Next.js 16.5.3 (App Router, Turbopack, Cache Components) · TypeScript · Tailwind CSS 4 ·
Drizzle ORM + `@libsql/client` (local SQLite in dev, Turso in production) · Zod 4 ·
`@google/genai` (Gemini) · pdfjs-dist (renders PDF previews to canvases in the review screen) ·
Vitest 5.

### What exists

| Path | Purpose |
| --- | --- |
| `lib/checks.ts` | 12 deterministic checks + Zod `extractionSchema` + normalisers + duplicate check helpers |
| `lib/determineVerdict.ts` | Single source of truth for the verdict (frozen, not edited) |
| `lib/llmProvider.ts` | `ExtractionProvider` interface + Gemini implementation (JSON mode, timeout, retries) |
| `lib/runChecks.ts` | Runs all checks (duplicate + deterministic) in one place, used by upload and edit |
| `lib/processInvoice.ts` | SHA-256 hash → extract → validate → run checks → verdict → save invoice + audit |
| `lib/invoiceService.ts` | List/get, reviewer edit re-check (never matches itself), approve, reject, audit |
| `lib/schema.ts`, `lib/db.ts`, `drizzle/` | Drizzle schema, DB connection, generated migration |
| `app/api/invoices/route.ts` | `GET` list (filter by verdict/status), `POST` upload (4 MB, PDF/PNG/JPG) |
| `app/api/invoices/[id]/route.ts` | `GET` one invoice + audit trail, `PATCH` reviewer edits (server re-runs checks) |
| `app/api/invoices/[id]/approve/route.ts` | `POST` approve; BLOCKED requires `overrideReason` (logged) |
| `app/api/invoices/[id]/reject/route.ts` | `POST` reject; `reason` required (logged) |
| `app/api/invoices/[id]/file/route.ts` | Serves the stored original for the review preview (images are shown directly; PDFs are rasterised to canvases by pdf.js in the client) |
| `app/components/DocumentPreview.tsx` | Renders the original document: `<img>` for PNG/JPG, pdf.js page-by-page canvases for PDF (worker served from `/pdf.worker.min.mjs`) |
| `scripts/copy-pdf-worker.mjs` | postinstall step that copies `node_modules/pdfjs-dist/build/pdf.worker.min.mjs` into `public/` |
| `app/page.tsx`, `app/components/UploadForm.tsx` | Drag-and-drop / keyboard upload, progress timer, error states |
| `app/invoices/page.tsx` | Invoice list with verdict/status filters and links to review |
| `app/invoices/[id]/page.tsx`, `app/components/ReviewClient.tsx` | Review screen: preview (images direct, PDFs via pdf.js canvases), verdict banner, plain-English reasons, low-confidence highlights, inline edit with live re-check, approve/reject, audit trail |
| `test-invoices/` | Synthetic invoices + manifest + expected ground truth |

### Verdict rules

| Verdict | When |
| --- | --- |
| `BLOCKED` | `duplicate-file` (same SHA-256) or `duplicate-vendor-number` (same normalised vendor + invoice number). Approving requires an explicit override reason. |
| `NEEDS_REVIEW` | Any other error or any warning: maths errors, missing/low-confidence critical fields, invalid date/currency, prompt injection, `possible-duplicate` (same vendor + total + date within 30 days, different invoice number), or extraction failure. |
| `SAFE_TO_APPROVE` | No errors, no warnings, and `vendorName`, `invoiceNumber`, `invoiceDate`, `totalAmount` all have confidence ≥ 0.85. |

The reviewer's Approve/Reject only changes `status`; the verdict is never overwritten by a human
decision. Editing a field re-runs all checks on the server and excludes the invoice itself from
duplicate lookups.

### Run locally

Requirements: Node.js 20+, npm.

```powershell
npm install
Copy-Item .env.example .env.local   # then fill in GEMINI_API_KEY and LLM_MODEL
```

`npm install` also runs the postinstall script `scripts/copy-pdf-worker.mjs`, which copies the
pdf.js worker (`node_modules/pdfjs-dist/build/pdf.worker.min.mjs`) into `public/`. That file is
gitignored (regenerated on install); the review screen serves it at `/pdf.worker.min.mjs`.
npm run drizzle:migrate             # creates tables in local.db (or Turso if env vars are set)
npm run dev                         # http://localhost:3000
```

Environment variables:

| Variable | Required | Notes |
| --- | --- | --- |
| `GEMINI_API_KEY` | yes (for real extraction) | Google AI Studio key |
| `LLM_MODEL` | yes | Exact model ID, e.g. `gemini-3.8-flash`; no hard-coded fallback |
| `LLM_FALLBACK_MODELS` | no | Comma-separated extra model IDs tried in rotation when the primary returns 429/500/503. A daily-quota 429 drops that model immediately; if none remain the upload fails fast with `extraction_failed`. |
| `LLM_PROVIDER` | no | Defaults to `gemini` |
| `LLM_THINKING_LEVEL` | no | Leave unset (or `none`) to omit `thinkingConfig`, matching the reference script. `low`/`medium`/`high` are sent as `thinkingLevel`. With `low` the model exceeded the 240 s timeout on `01`; with it omitted the same file completed in 174 s. |
| `TURSO_DATABASE_URL` | production | If unset, uses `file:local.db` |
| `TURSO_AUTH_TOKEN` | production | Turso token; not needed for local file DB |

Tests, type-check and build:

```powershell
npm test
npx tsc --noEmit
npm run build
```

### Deploy to Vercel + Turso

1. **Create a Turso database** (CLI or dashboard) and copy the URL and auth token:
   `turso db create invoice-extraction` then `turso db show invoice-extraction --url` and
   `turso db tokens create invoice-extraction`.
2. **Apply migrations to Turso** from your machine with the production env vars set:
   ```powershell
   $env:TURSO_DATABASE_URL="libsql://<your-db>.turso.io"
   $env:TURSO_AUTH_TOKEN="<token>"
   npm run drizzle:migrate
   ```
   The generated migration lives in `drizzle/0000_init.sql`.
3. **Deploy** (Vercel dashboard import, or `vercel` CLI) and set these environment variables in
   the Vercel project for Production/Preview:
   `GEMINI_API_KEY`, `LLM_MODEL`, `LLM_PROVIDER=gemini`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`.
   No build-time secrets are needed; all are read at request time.
4. **Function duration**: `app/api/invoices/route.ts` exports `maxDuration = 300`. Vercel Hobby
   with Fluid Compute (default) allows up to 300 s; the slowest real extraction observed during
   development was 174 s. The Gemini provider has its own 240 s timeout and retry policy.
5. **Smoke test** the deployment:
   - `GET /` renders the upload page.
   - Upload `test-invoices/01_clean_gst_intrastate.pdf` → 201, `verdict: SAFE_TO_APPROVE`, then
     the review page opens with preview, fields and reasons.
   - Upload `test-invoices/08_exact_duplicate_of_01.pdf` → 201, `verdict: BLOCKED`,
     `duplicateType: fileHash`; Approve is disabled until an override reason is typed.
   - Upload `test-invoices/06_math_error_total.pdf` → `verdict: NEEDS_REVIEW` with `total-math`.
   - Edit a field on the review screen → PATCH returns updated checks; audit trail gains `edited`.
   - Reject without a reason → 400; approve a BLOCKED invoice without a reason → 409.
   - `GET /api/invoices?verdict=BLOCKED` returns only blocked invoices.
6. **Pre-submit checklist**:
   - [ ] `npm test` all green; `npx tsc --noEmit` no errors; `npm run build` succeeds.
   - [ ] `git status` clean; no `.env.local`, `*.db`, `.next`, `.vercel` tracked.
   - [ ] `git log -p | findstr /i "AIza"` returns nothing (also search for the Turso token
         prefix `eyJhbGciOi`).
   - [ ] `.env.example` contains placeholders only.
   - [ ] Real smoke test run on the deployed URL and recorded in `VERIFICATION_LOG.md`.
   - [ ] Rotate any credential that was ever placed in a non-secret file.

### Free-tier caveat

The Gemini free tier may use submitted inputs to improve Google products. Do not upload real
council or personal invoices on the free tier; use a paid tier or a data-processing agreement for
production.

## How I checked it works

All raw runs and their real output are in [`VERIFICATION_LOG.md`](./VERIFICATION_LOG.md). Summary:

- **Unit tests** (`npm test`): deterministic checks, normalisation, duplicate helpers, verdict
  regression tests, `processInvoice` pipeline with a temp SQLite DB and a **stub provider** (stub
  is used only in automated tests, never in the app), and `invoiceService` tests (self-exclusion
  on re-check, edit flips verdict, BLOCKED override required and logged, reject reason required
  and logged, list filters).
- **Type-check**: `npx tsc --noEmit` → 0 errors.
- **Production build**: `npm run build` succeeds (Next.js 16.5.3).
- **Real Gemini extraction through the local production server** (`npm run start`, `.env.local`):
  - `01_clean_gst_intrastate.pdf` → `SAFE_TO_APPROVE`, all fields matching ground truth, 174 s
    (with `thinkingConfig` omitted). With `LLM_THINKING_LEVEL=low` the same call exceeded the
    240 s timeout; the local `.env.local` currently sets `low`, so unset it (or set `none`) for
    faster calls. (The API rejects the literal value `"none"`; the provider now omits
    `thinkingConfig` instead of sending it.)
  - `08_exact_duplicate_of_01.pdf` → `BLOCKED` (`duplicateType: fileHash`) in 0.068 s, no LLM
    call, audit logged.
  - Edit re-check: changing total to 52,813.80 → `NEEDS_REVIEW` with `total-math`; changing back
    → `SAFE_TO_APPROVE` with zero checks (a 1-paise change stays SAFE by the 1-minor-unit
    tolerance). Approve/reject keep the verdict and change only status; reject without a reason
    → 400; approve a BLOCKED invoice without an override reason → 409, with a reason → approved
    and the reason is in the audit trail; unsupported file type → 415.
  - `06_math_error_total.pdf` → `NEEDS_REVIEW` in 88.9 s with `total-math` (subtotal 64,200 +
    tax 11,556 = 75,756, but the printed total is 76,756). The first attempt hit a Gemini 503
    storm and timed out at 280 s during retry backoff; the retry succeeded.
  - `04_scan_noisy.jpg` → `SAFE_TO_APPROVE` in 127.8 s (after two 503 retries); every field
    matched the ground truth. The model reported 0.98–0.99 confidence on the noisy scan, so no
    low-confidence warning fired; all four starter invoices were run through the real API.
- Real runs exposed and fixed four bugs: retry fallback treated ms as seconds; timeout was too
  tight (150 s → 240 s); `thinkingLevel: "none"` was rejected by the API; and a BLOCKED duplicate
  copy was poisoning the original invoice's re-check (blocked rows are now excluded from
  duplicate lookups).

Known gaps / honest limits:

- `04_scan_noisy.jpg` was read with high model confidence (0.98–0.99) and passed as
  `SAFE_TO_APPROVE`; the model's self-reported confidence is not calibrated, so a confidently
  wrong, arithmetically self-consistent read relies on the human review step.
- Real-model tests cover INR/GST invoices only; GBP is covered by stub tests.
- No automated browser/E2E test of the UI; UI was verified by production build, server-rendered
  page requests and API smoke tests.
- `npm run lint` is not clean (pre-existing `no-explicit-any` and `require()` findings, mostly in
  tests and the frozen reference scripts). Tests, `tsc` and `build` are the enforced gates.
- Duplicate detection is exact-normalised, not fuzzy: "ACME Ltd" and "ACME Limited" are different
  vendors. A fuzzy vendor match would be a follow-up.
- No authentication or rate limiting.

## How I used AI tools

Honest write-up in [`AI_USAGE.md`](./AI_USAGE.md). In short: an AI coding agent wrote most of the
implementation from my direction, including tests and docs. It also made real mistakes —
fabricating a test result in an earlier session, a `new Set` misuse, and an incorrect Gemini call
shape — which I caught by re-running commands and reading the raw output. The rules I enforced:
never report a result that was not actually run; never use mock data as evidence; keep
`lib/determineVerdict.ts` and `scripts/testRealExtraction.ts` frozen; never read or commit
`.env.local`. Every command output in the verification log is copied from a real terminal run.

## What I'd do next

1. Run the remaining real-document cases (04 noisy scan, and the generated extra cases: discount
   trap, three-document bundle, ambiguous date, prompt injection, multipage, GBP) and record the
   raw output.
2. Add a browser E2E test (Playwright) for the upload → review → approve/reject flow and keyboard
   navigation.
3. Make duplicate matching fuzzier for vendor names (e.g. "Ltd" vs "Limited") while keeping the
   invoice-number match strict, and let the clerk dismiss a `possible-duplicate` with a reason.
4. Store only what is needed: consider object storage for file previews instead of base64 in
   SQLite/Turso, and add retention/deletion rules.
5. Add auth/roles, rate limiting on upload, and structured server logging.
6. Try lowering Gemini thinking effort on the slowest files to cut worst-case latency, and compare
   accuracy against the default before changing anything.
7. Integrate with the real finance system (export approved invoices, match POs).

## Demo link

**Live demo:** <https://invoice-ibsl.vercel.app/> (Vercel project `invoice-ibsl`, Turso database
`invoice-pardu`, region `aws-ap-south-1`). Source: <https://github.com/Pardu2005/Invoice>.
Local demo: `npm run dev` → <http://localhost:3000>.

Deployment notes (as of 2026-12-21):

- The Vercel project env vars are `GEMINI_API_KEY`, `LLM_MODEL`, `LLM_FALLBACK_MODELS`,
  `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` (Production + Preview). `LLM_THINKING_LEVEL` is unset,
  so `thinkingConfig` is omitted (same as the reference script).
- `LLM_MODEL` on the live deployment is temporarily `gemini-3.5-flash-lite` (not the
  `gemini-3.8-flash` used in the recorded real runs): the API key is on Gemini's free tier, whose
  `gemini-3.8-flash` allowance is 20 requests/day and was exhausted by the recorded runs, while
  `gemini-3.7-flash`/`3.6`/`3.5` returned 503 (high demand) or 429 and `gemini-flash-lite-latest`
  is not served on API v1. `LLM_FALLBACK_MODELS=gemini-4-helium,gemini-3.1-flash-lite` rotates to
  the next model on a 503/429 (the free tier also returns intermittent `503 UNAVAILABLE` under
  load). Switching back to `gemini-3.8-flash` is an env-var change and redeploy with no code
  change.
- Failed extraction attempts created while testing the deployment were deleted from Turso; the
  live list contains only real extracted invoices (one row per verdict: `SAFE_TO_APPROVE`,
  `NEEDS_REVIEW`, `BLOCKED`).
