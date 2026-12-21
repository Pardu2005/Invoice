# Decisions

A running log of the decisions that shape the tool. Each one says what was decided and why.

## Verdict rules

- **`BLOCKED` only for the two hard duplicates**: `duplicate-file` (same SHA-256 bytes) and
  `duplicate-vendor-number` (same normalised vendor + normalised invoice number).
  *Reconciliation:* an earlier task brief listed `possible-duplicate` as BLOCKED, while the
  checks task defines `possible-duplicate` as a **warning**. The warning interpretation is the one
  implemented: same vendor + same total + same date within 30 days but a **different** invoice
  number is a warning → `NEEDS_REVIEW`. It is surfaced to the clerk, not hard-blocked, because a
  vendor can legitimately issue two invoices with the same total on the same day.
- **Confidence is the model's self-report and is not calibrated**: on the noisy scan `04` the
  model reported 0.98–0.99 confidence. Low confidence flags a critical field for review, but a
  confidently wrong, arithmetically self-consistent read can only be caught by the human looking
  at the preview — which is why the review screen shows the original beside the fields and never
  auto-approves.
- **Extraction failure is `NEEDS_REVIEW`, not BLOCKED**: an unreadable file is saved with status
  `extraction_failed`, verdict `NEEDS_REVIEW` and an error reason, so the clerk can still see it
  and review/reject it. It does not silently disappear and is not treated as a duplicate block.
- **Prompt injection and maths errors are `NEEDS_REVIEW`**, not BLOCKED: the clerk must look, but
  the tool does not make the decision for them.
- **`SAFE_TO_APPROVE` requires zero errors, zero warnings and confidence ≥ 0.85** on all four
  critical fields (`vendorName`, `invoiceNumber`, `invoiceDate`, `totalAmount`). A missing
  confidence entry counts as "not confident".
- **Approve/Reject never changes the verdict**; it only changes `status` (`approved`/`rejected`)
  and writes an audit row. Approving a BLOCKED invoice requires a non-empty `overrideReason`,
  which is stored in the audit log. Rejecting requires a non-empty reason.
- `lib/determineVerdict.ts` is the single source of truth and was **not modified** (frozen).
  Earlier confusion about `.flat()` was a bad test fixture (passing an object instead of an
  array), not a bug in the file; a regression test file was added instead.

## Extraction (LLM)

- **The LLM only extracts; it never decides the verdict.**
- **Model ID is read strictly from `LLM_MODEL`** and the provider throws if it is missing. No
  hard-coded model name, so the deployed behaviour is always explicit. Optional
  `LLM_FALLBACK_MODELS` (comma-separated) rotates through extra models when the primary returns a
  retryable 429/500/503 — added after the live demo hit repeated 503 "high demand" errors on a
  single free-tier model. A 429 that says the daily quota is exhausted skips that model
  immediately (or fails fast when no candidate remains) instead of sleeping through the backoff.
- **Prompt text is copied verbatim** from the frozen reference script
  `scripts/testRealExtraction.ts` into `lib/llmProvider.ts` so there is a single source of truth
  for the prompt wording.
- **Call shape matches the reference script**: `client.models.generateContent({ model,
  contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType, data: base64 } }] }],
  config: { responseMimeType: "application/json", temperature: 0 } })`. Optional
  `LLM_THINKING_LEVEL` / `LLM_THINKING_BUDGET` env vars add a `thinkingConfig` without changing
  the default shape.
- **Retries/timeout**: 240 s per extraction (`EXTRACTION_TIMEOUT_MS`), HTTP 429/503 retried up to
  5 attempts with backoff (respecting a `retryDelay` hint, capped), network errors up to 3
  attempts. JSON is parsed once; Zod validation failures are not retried.
- **Failed and blocked rows don't count as duplicates**: rows with status `extraction_failed` or
  `blocked` are excluded from all duplicate lookups, so a timed-out attempt does not block a
  retry and a BLOCKED copy does not poison the original invoice's re-check.
- **Thinking level**: `LLM_THINKING_LEVEL` unset or `none` omits `thinkingConfig` entirely
  (the API rejects the literal `"none"`). The local env had `LOW`, which made real calls exceed
  240 s; omitting it completed in 174 s.
- **Provider interface**: `ExtractionProvider` allows swapping providers via `LLM_PROVIDER`;
  tests inject a stub provider (only in automated tests — never used by the app).
- **Free-tier caveat**: Gemini free-tier inputs may be used to improve Google products; documented
  in the README.

## Money, normalisation, data

- **Money is integer minor units everywhere in storage and comparisons.** Extraction gives major
  units as printed; conversions use `Math.round(value * 100)` and checks compare integer minor
  units, including line items with discounts.
- **Normalisation**:
  - vendor: lowercase, hyphens/underscores → spaces, punctuation removed, leading zeros stripped,
    whitespace collapsed. No suffix equivalence (`Ltd` ≠ `Limited`) — documented limitation.
  - invoice number: lowercase, leading zeros of each digit run stripped, all non-alphanumerics
    removed. `KS/2026-27/0412` = `ks-2026-27-412` = `ks 2026 27 0412` → `ks202627412`.
  - Flipkart-style order IDs are not invoice numbers; a different invoice number is not a
    `duplicate-vendor-number`. It can only become a `possible-duplicate` warning if vendor, total
    and date also match.
- **Re-checks never match the invoice against itself**: `buildDuplicateCheckContext(db, excludeId)`
  adds `id != excludeId` to every duplicate query.
- **Schema tolerance**: the model returns `null` for anything it cannot see; Zod transforms
  `null` to `""`/`0` so missing values flow into checks and produce `NEEDS_REVIEW` instead of
  crashing validation. Only malformed values (e.g. a date not in `YYYY-MM-DD`) fail validation.
- **File storage**: the uploaded bytes are stored base64 in the `invoices.file_data` column so the
  review screen can show the original next to the fields. Simple for a take-home; object storage
  is the production follow-up.
- **Upload limits**: 4 MB and PDF/PNG/JPG, enforced in the UI and again in the API route
  (415 for wrong type, 413 for too large, 400 for empty/missing). Vercel's request body cap is
  ~4.5 MB.
- **Extraction failure rows**: saved with `status = "extraction_failed"`, `verdict =
  "NEEDS_REVIEW"`, and an `extraction_failed` audit row, so failures are visible and reviewable.

## API and persistence

- Endpoints: `POST /api/invoices` (upload), `GET /api/invoices` (optional `verdict`/`status`
  filters), `GET /api/invoices/[id]` (invoice + parsed extraction + checks + audit),
  `PATCH /api/invoices/[id]` (reviewer edits, checks re-run server-side), `POST
  /api/invoices/[id]/approve`, `POST /api/invoices/[id]/reject`, plus `GET
  /api/invoices/[id]/file` for the preview. List/get responses omit the base64 file data.
- **Server re-runs checks on every edit**; the client never sends a verdict. Editing an invoice
  resets its status to `pending` (or `blocked` if the new verdict is BLOCKED), so a previously
  approved invoice must be re-approved after an edit.
- **Audit log actions**: `uploaded`, `extraction_failed`, `edited`, `approved`, `rejected`, each
  with JSON details (verdict, duplicate type, edits, override reason, rejection reason).
- **Drizzle migrations**: generated SQL in `drizzle/0000_init.sql`; `npm run drizzle:migrate`
  applies it to the DB selected by `TURSO_DATABASE_URL` (defaults to `file:local.db`).
- **Dependencies fixed**: `@google/genai`, `zod`, `@libsql/client`, `drizzle-orm` were previously
  resolved only from a parent folder's `node_modules`; they are now declared in `package.json`
  dependencies so a clean install / Vercel build works.

## Deployment and Next.js 16 specifics

- **Vercel Hobby max function duration**: 300 s with Fluid Compute (default on Hobby in 2026;
  source: Vercel docs "Configuring maximum duration for Vercel Functions" / "Vercel Functions
  Limits", corroborated by Encore's 2026 timeout guide). `export const maxDuration = 300` is set
  on `app/api/invoices/route.ts`; observed slowest real extraction was 174 s.
- The installed Next.js 16.5.3 has `cacheComponents` enabled in `next.config.ts`. Route segment
  configs `runtime` and `dynamic = "force-dynamic"` are rejected by the build, so route handlers
  rely on the default Node.js runtime, and the two DB-backed pages use `export const instant =
  false` to opt out of prerendering.
- **Inline PDF preview via pdf.js**: the review screen renders PDF originals as page-by-page
  canvases with `pdfjs-dist` instead of an iframe (the browser iframe was blank/black in the
  demo). Images (PNG/JPG) are shown directly via `GET /api/invoices/[id]/file`. The pdf.js worker
  is copied into `public/` by the postinstall script `scripts/copy-pdf-worker.mjs`; the copied
  file is gitignored and regenerated on install.

## Testing

- Temp SQLite DBs in the OS temp directory, cleaned up after each test; the stub provider is used
  only in tests and is clearly labelled as such.
- Real extraction results come only from the Gemini provider via `GEMINI_API_KEY`; there are no
  mock extractors in the repo (the former `lib/mockExtraction.ts` and `lib/testExtractionPipeline.ts`
  were removed as dead code).
- `VERIFICATION_LOG.md` contains only real terminal runs. Anything not executed is marked
  `NOT RUN YET`.
