# SmartDocs invoice extraction — session summary for the review team

**Date:** 21–22 December 2026
**Live demo:** <https://invoice-ibsl.vercel.app/>
**Source:** <https://github.com/Pardu2005/Invoice> (branch `main`, HEAD `785e04d`)
**What this is:** a plain-language record of the work session — what was built and fixed, how it
was verified (real runs only), how the live deployment is set up, the incidents hit along the way
and how they were resolved, and what is still open. No secrets are included.

---

## 1. What the app does

SmartDocs is an invoice-intake tool. A clerk uploads a PDF/PNG/JPG invoice (max 4 MB); the app:

1. **Hashes the file** and checks for an exact duplicate *before* calling the LLM. An exact
   duplicate is saved as `BLOCKED` (`duplicate-file`) in milliseconds with zero LLM cost.
2. **Extracts fields with Gemini** — vendor, tax IDs, invoice number, dates, currency, line
   items, subtotal, tax, total, per-field confidence + source text, `suspiciousInstructions`,
   `documentNotes`. The prompt and call shape are copied verbatim from the frozen reference
   script `scripts/testRealExtraction.ts`.
3. **Validates** the model output with Zod (`lib/checks.ts`).
4. **Runs deterministic checks** (`lib/checks.ts`): money is handled as integer minor units;
   line/tax/total arithmetic (1 minor-unit tolerance), invoice-date sanity, confidence floors on
   critical fields, vendor+invoice-number duplicates, instruction-like text in the document.
5. **Computes the verdict** with the frozen `lib/determineVerdict.ts`:
   - `BLOCKED` — duplicate file or duplicate vendor + invoice number
   - `NEEDS_REVIEW` — any other error or warning (incl. `possible-duplicate`, extraction failure)
   - `SAFE_TO_APPROVE` — no errors/warnings and every critical confidence ≥ 0.85
6. **Review UI** — document preview (PDF rendered client-side with pdf.js canvases; images via
   `<img>`), editable extracted fields, checks shown next to fields, approve / reject / edit.
   Edits re-run the checks server-side; approve/reject never changes the verdict. Approving a
   `BLOCKED` invoice requires an explicit `overrideReason` (logged); rejecting requires a `reason`.

**Stack:** Next.js 16 (App Router) · TypeScript · Tailwind CSS 4 · Drizzle ORM + `@libsql/client`
(local SQLite in dev, Turso in production) · `@google/genai` (Gemini) · Zod 4 · Vitest.

**API:** `POST /api/invoices` (upload, `maxDuration = 300`), `GET /api/invoices` (list, optional
`verdict`/`status` filters), `GET/PATCH /api/invoices/[id]`, `POST /api/invoices/[id]/approve`,
`POST /api/invoices/[id]/reject`, `GET /api/invoices/[id]/file`.

---

## 2. What changed in this session (chronological)

Earlier commits in the session (up to `c4ec335`) built the core and fixed bugs found by testing:

- `99d9a98` — fixed a retry-backoff unit bug (ms vs s), added the 240 s extraction timeout,
  provider tests, docs rewrite.
- `6b855e8` — exact-file duplicates short-circuit before the LLM call; `extraction_failed` rows
  excluded from duplicate lookups; timeout raised 150 s → 240 s.
- `1dd68e2` — `LLM_THINKING_LEVEL` unset/`none` omits `thinkingConfig` (the API rejects the literal
  `"none"`); `blocked` rows excluded from duplicate lookups; 73 tests.
- `3ab297a`, `49216a7` — verification log with real runs, README/DECISIONS/AI_USAGE accuracy,
  secret-scan command no longer prints a credential prefix.
- `eba0c9d`, `ebeef67` — UI preview via pdf.js canvases, light theme, list columns
  (Invoice # / Date) visible at all widths, review grid, worker copied on `postinstall`.
- `c4ec335` — removed unreferenced dead code (`lib/mockExtraction.ts`,
  `lib/testExtractionPipeline.ts`, `scripts/testProvider.ts`, `scripts/listModels.ts`); docs now
  say there are no mock extractors in the repo.

Then, in the deployment part of the session:

- `e751d07` — Turso schema migrated and the app deployed to Vercel; added `.vercelignore`
  (`.env*`, `*.db*`, `tmp-*`, `.vercel`); README demo link; `VERIFICATION_LOG.md` §10.
- `f009368` — **LLM resilience** (`lib/llmProvider.ts`): optional `LLM_FALLBACK_MODELS`
  (comma-separated) is rotated with `LLM_MODEL` across the 5 HTTP retry attempts; a 429 that
  reports the daily quota as exhausted drops that model immediately and fails fast when no
  candidate remains; the final attempt no longer sleeps before throwing. Helpers
  `isDailyQuotaError`, `parseFallbackModels`, `pickAttemptModel` are unit-tested (73 → 77 tests).
- `785e04d` — README demo notes; `VERIFICATION_LOG.md` §11 (live-demo hardening + production runs).

---

## 3. Live deployment

| | |
| --- | --- |
| Hosting | Vercel, project `invoice-ibsl` (team `arena-897d`), production URL <https://invoice-ibsl.vercel.app/> |
| Database | Turso (`libsql://invoice-pardu.aws-ap-south-1.turso.io`), tables `invoices`, `audit_log`, `__drizzle_migrations` (created with `npm run drizzle:migrate`) |
| Env vars (names only) | `GEMINI_API_KEY`, `LLM_MODEL`, `LLM_FALLBACK_MODELS`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` (Production + Preview). `LLM_THINKING_LEVEL` is unset, so `thinkingConfig` is omitted. |
| Live model | `LLM_MODEL=gemini-3.5-flash-lite`, `LLM_FALLBACK_MODELS=gemini-4-helium,gemini-3.1-flash-lite` (see §5 for why) |
| Function limit | `maxDuration = 300` on the upload route; slowest observed real extraction 174 s |
| Auto-deploy | GitHub `main` push triggers a Vercel production build; `vercel deploy --prod` was also used for env-var-only changes |

Switching back to `gemini-3.8-flash` is an env-var change + redeploy, no code change.

---

## 4. Verification (real runs only)

Full raw outputs are in `VERIFICATION_LOG.md`. Summary of what was actually run:

**Gates (re-run 22 Dec 06:04 IST on `785e04d`)**

```
npx tsc --noEmit        -> exit 0
npm test -- --run       -> Test Files 5 passed (5), Tests 77 passed (77)
npm run build           -> succeeded (all routes listed)
```

**Local real Gemini runs** (`gemini-3.8-flash`, recorded in `VERIFICATION_LOG.md` §5)

| Run | Result |
| --- | --- |
| `01_clean_gst_intrastate.pdf` via local API | `SAFE_TO_APPROVE` in 174 s |
| `08_exact_duplicate_of_01.pdf` | `BLOCKED` (`fileHash`) in 0.068 s, no LLM call |
| `04_scan_noisy.jpg` | `SAFE_TO_APPROVE` in 127.8 s; every field matched ground truth; model reported 0.98–0.99 confidence despite the noise (manifest allows SAFE if fields are correct) |
| `06_math_error_total.pdf` | `NEEDS_REVIEW` with `total-math` in 88.9 s |
| Edit re-check, approve, BLOCKED override, reject, bad file type | PASS |

**Production runs on <https://invoice-ibsl.vercel.app/> (2026-12-21)**

| Upload | HTTP / time | Result |
| --- | --- | --- |
| `01_clean_gst_intrastate.pdf` | 201, 6.88 s | `SAFE_TO_APPROVE`, Kaveri Stationers Pvt Ltd, `ks202627412`, 5281280 (INR 52,812.80), 2026-11-24 — same file hash as the local run |
| `06_math_error_total.pdf` | 201, 6.74 s | `NEEDS_REVIEW`, Sutlej Cleaning Services, `scs1182`, 7675600 (INR 76,756.00), 2026-11-30 |
| `test_invoice_with_flaws.pdf` | 201, 67.5 s | `NEEDS_REVIEW`, Apex Cloud Tech Solutions Pvt Ltd, `inv2026842`, 4814250 (INR 48,142.50), 2026-12-21 |
| `01_clean_gst_intrastate.pdf` again | 201, 4.03 s | `BLOCKED` (duplicate-file, no LLM call) |
| `08_exact_duplicate_of_01.pdf` | 201 | `BLOCKED` (duplicate-file) |
| `wrong_invoice.pdf` | 201 | `NEEDS_REVIEW`, total 1200000 (INR 12,000.00) |
| `fake_invoice.pdf` | 201 | `NEEDS_REVIEW`, `extraction_failed`: `invoiceDate: Expected date as YYYY-MM-DD` (Zod validation rejected the non-ISO date — expected for a fake invoice) |

**Live list at the time of writing (7 rows):**

```
01_clean_gst_intrastate.pdf   SAFE_TO_APPROVE  pending
06_math_error_total.pdf       NEEDS_REVIEW     pending
test_invoice_with_flaws.pdf   NEEDS_REVIEW     pending
wrong_invoice.pdf             NEEDS_REVIEW     pending
01_clean_gst_intrastate.pdf   BLOCKED          blocked   (duplicate-file)
08_exact_duplicate_of_01.pdf  BLOCKED          blocked   (duplicate-file)
fake_invoice.pdf              NEEDS_REVIEW     extraction_failed
```

**Live endpoint checks (22 Dec 06:04 IST):** `/` 200, `/invoices` 200, `/invoices/[id]` 200,
`/api/invoices` 200, `/api/invoices/[id]/file` 200 (`application/pdf`).

---

## 5. Incidents hit during deployment, and fixes (kept for honesty)

1. **Old deployment URL returned `DEPLOYMENT_NOT_FOUND`** — the first Vercel project had been
   removed/recreated by the account owner. The active project is `arena-897d/invoice-ibsl` →
   <https://invoice-ibsl.vercel.app/>. (Two other guessed URLs only served the Vercel login page.)
2. **`/api/invoices` returned HTTP 500** — the Vercel project had no env vars. After adding
   `GEMINI_API_KEY`, `LLM_MODEL`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` and applying the
   schema to Turso, it returned `200 {"invoices":[]}`.
3. **`429 RESOURCE_EXHAUSTED` on uploads** — the Gemini key is on the **free tier**: 20
   requests/day for `gemini-3.8-flash`, which was used up by the recorded real runs. Probes on
   the API version the SDK calls (v1): `gemini-3.7-flash` → 429 quota, `gemini-3.6/3.5-flash` →
   503 high demand, `gemini-flash-lite-latest` → 404 (not on v1), `gemini-3.5-flash-lite` → 200.
   Switched the live `LLM_MODEL` to `gemini-3.5-flash-lite` and deleted the failed rows from
   Turso. Free-tier quota resets at midnight Pacific = 08:00 UTC = 13:30 IST.
4. **Browser showed "Upload failed: Network error while uploading: Failed to fetch"** — this was
   *not* a quota error. Vercel runtime logs showed the request reached the function and Gemini
   returned `503 UNAVAILABLE` (high demand) on all 5 attempts over ~2 minutes
   (`Attempt 1..4 retryable: status: 503`, waits 5/15/30/60 s). The server then saved the invoice
   as `extraction_failed` / `NEEDS_REVIEW`, but the browser had already lost the response.
   Fixed in `f009368`: `LLM_FALLBACK_MODELS` rotation across attempts, fail-fast on daily-quota
   429, no sleep on the last attempt. If a "Failed to fetch" ever happens, the invoice is often
   already saved — check "View all invoices".
5. **Fallback list needed widening** — with only `gemini-4-helium` as fallback, one upload saw
   both models return 503 in the same window (123.3 s, `extraction_failed`). Added
   `gemini-3.1-flash-lite` to `LLM_FALLBACK_MODELS`; the next real uploads succeeded.
6. **`fake_invoice.pdf`** — `extraction_failed` because Zod rejected the non-ISO invoice date
   (`Expected date as YYYY-MM-DD`). This is the validator working as intended, not a service
   failure.

---

## 6. Decisions and trade-offs (details in `DECISIONS.md`)

- **The LLM only extracts; it never decides the verdict.** `lib/determineVerdict.ts` is frozen
  and untouched; prompt and call shape are copied verbatim from `scripts/testRealExtraction.ts`.
- **Money = integer minor units** end to end; 1 minor-unit tolerance so a 1-paise rounding edit
  stays SAFE while a ₹1 edit flips to `NEEDS_REVIEW` (`total-math`).
- **Exact-file duplicate short-circuits before the LLM call**; `blocked` and `extraction_failed`
  rows are excluded from duplicate lookups (a BLOCKED copy must not poison the original).
- **Model ID is read strictly from `LLM_MODEL`** (no hard-coded model). Optional
  `LLM_FALLBACK_MODELS` only rotates on retryable 429/500/503.
- **Model self-reported confidence is not calibrated** — on the noisy scan `04` the model reported
  0.98–0.99; the confidence floor flags low values but cannot detect overconfidence.
- **Approve/reject never changes the verdict.** Approving a `BLOCKED` invoice requires an
  explicit `overrideReason` (logged); rejecting requires `reason`; edits re-run checks
  server-side.
- **No mock extractors in the repo** — unreferenced dead helper scripts were removed; tests use
  stubbed providers only.
- **Secrets hygiene:** `.env*`, `*.db`, `.next`, `.vercel` are gitignored; `.env.example` has
  placeholders only. An untracked `.env.example` that once contained real-looking credentials was
  never committed and was replaced; those credentials should be rotated.
- **Known gaps:** auth/roles are out of scope (single tenant); file bytes are stored as base64 in
  the DB (fine for a take-home, object storage would be better at scale); lint is not clean
  (pre-existing `no-explicit-any` etc., see `VERIFICATION_LOG.md` §8 — not a gate).

---

## 7. Not run yet / limitations to know when reviewing

- **Real GBP/UK VAT invoice through Gemini** — NOT RUN (all real test invoices are INR/GST; GBP
  is covered only by stub tests).
- **Real `gemini-3.8-flash` extraction on the live Vercel deployment** — NOT RUN (free-tier
  quota for that model was exhausted by the local runs; the live deployment currently uses
  `gemini-3.5-flash-lite` with fallbacks, as described in §5).
- **Browser E2E test** — NOT RUN (no Playwright suite; pages and API were checked with curl).
- **Free-tier quota:** 20 requests/day/model/project on `gemini-3.8-flash`; the live
  `gemini-3.5-flash-lite` cap is not shown until hit, and free-tier models also return
  intermittent `503 UNAVAILABLE` under load. Enabling billing on the Google AI Studio project is
  the only way to remove the daily cap; the fallback rotation reduces the impact of 503 bursts.
- **Reviewers can exercise most of the app without quota:** duplicate re-uploads (`BLOCKED`),
  approve, reject and edits make zero Gemini calls; only a new upload needs the LLM.

---

## 8. How to run locally

```powershell
npm install                          # postinstall copies the pdf.js worker
npm run drizzle:migrate              # creates tables in local.db (or Turso if env vars are set)
npm run dev                          # http://localhost:3000
npm test -- --run
npx tsc --noEmit
npm run build
```

Env vars: see `.env.example` (`GEMINI_API_KEY`, `LLM_MODEL`, optional `LLM_FALLBACK_MODELS`,
`LLM_PROVIDER`, `LLM_THINKING_LEVEL`, `LLM_THINKING_BUDGET`, `TURSO_DATABASE_URL`,
`TURSO_AUTH_TOKEN`). Deployment steps: README "Deploy to Vercel + Turso".

---

## 9. Recent commit log

```
785e04d docs: record live-demo hardening (fallback models, quota fail-fast) and production runs
f009368 feat(llm): rotate LLM_FALLBACK_MODELS on 429/500/503; fail fast on daily quota
e751d07 docs: record Turso + Vercel production run; add .vercelignore
c4ec335 chore: remove dead mock/test helper scripts ...; update docs
eba0c9d UI preview: pdf.js canvas for PDFs, light theme, list Invoice#/Date columns visible ...
ebeef67 docs: record real 04/06 Gemini runs, final smoke state, calibration note ...
49216a7 docs: avoid leaking credential prefix in verification log scan command
3ab297a docs: final verification log with real runs, deployment steps, accurate README/DECISIONS/AI_USAGE
1dd68e2 fix: thinkingLevel none omits config; ignore blocked rows in duplicate lookups; 73 tests
6b855e8 fix: short-circuit exact-file duplicates before LLM call; exclude failed rows; 240s timeout
99d9a98 fix: retry backoff seconds bug, add extraction timeout, provider tests; docs rewrite
68f56ba feat: API routes, invoice service, review UI, migrations, deps; 68 tests
```

---

## 10. Where to look

| File | What it covers |
| --- | --- |
| `README.md` | Problem, questions, assumptions, what was built, how to run/deploy, how checks work, AI usage, next steps, demo link |
| `QUESTIONS_AND_ASSUMPTIONS.md` | Questions asked of the business + assumptions made where answers were not available |
| `DECISIONS.md` | Design decisions and trade-offs |
| `AI_USAGE.md` | How AI tools were used during the build |
| `VERIFICATION_LOG.md` | Every real command/output, incidents, lint honesty, not-run list, production runs (§10, §11) |
| `SESSION_SUMMARY.md` | This document |
