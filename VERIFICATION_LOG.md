# Verification log

Only real runs are recorded here, with raw terminal output. Anything not executed is marked
`NOT RUN YET` with the reason. Date: 2026-12-21. Windows PowerShell, Node.js v24, Next.js 16.5.3.

| Check | Result |
| --- | --- |
| `npm test -- --run` | PASS — 5 files, 73 tests |
| `npx tsc --noEmit` | PASS — 0 errors |
| `npm run build` | PASS |
| `drizzle-kit migrate` (local SQLite) | PASS |
| Real Gemini extraction via local API, `01_clean_gst_intrastate.pdf` | PASS — `SAFE_TO_APPROVE` in 174 s |
| Exact duplicate `08_exact_duplicate_of_01.pdf` via local API | PASS — `BLOCKED` (`fileHash`) in 0.068 s, no LLM call |
| Edit re-check, approve, override, reject via local API | PASS |
| Real Gemini extraction, `06_math_error_total.pdf` via local API | NOT COMPLETED — Gemini returned 503 three times; client timed out at 280 s during retry backoff |
| Real Gemini extraction, `04_scan_noisy.jpg` | NOT RUN YET |
| Turso production migration | NOT RUN YET — no production credentials |
| Vercel deploy + deployed smoke test | NOT RUN YET — not deployed from this environment |
| Browser E2E test | NOT RUN YET — no Playwright suite |

---

## 1. Unit + integration tests

Command: `npm test -- --run`

```
> invoice-extraction-tool@0.1.0 test
> vitest run --run


 RUN  v5.1.2 C:/Users/pardu/PycharmProjects/invoice-extraction-tool


 Test Files  5 passed (5)
      Tests  73 passed (73)
   Start at  17:59:24
   Duration  5.03s (import 52%, tests 38%, transform 8%, worker 1%)
```

Covers: deterministic checks + normalisation (`lib/checks.test.ts`), verdict rules
(`lib/determineVerdict.test.ts`), pipeline with temp SQLite + **stub provider used only in tests**
(`lib/processInvoice.test.ts`: clean → SAFE_TO_APPROVE; same bytes → BLOCKED duplicate-file with
0 LLM calls; same vendor+number → BLOCKED duplicate-vendor-number; provider throws →
extraction_failed/NEEDS_REVIEW; same vendor+total+date, different number → NEEDS_REVIEW
possible-duplicate; different number and date → SAFE_TO_APPROVE; failed extraction does not block
a retry), service layer (`lib/invoiceService.test.ts`: re-check excludes self; BLOCKED copy does
not poison original's re-check; editing total to 999 flips to NEEDS_REVIEW with `total-math`;
approve BLOCKED requires override reason and logs it; reject requires reason and logs it;
approve/reject keep verdict; list filters), retry backoff units (`lib/llmProvider.test.ts`).

## 2. Type-check

Command: `npx tsc --noEmit`

Output: (no output) — exit code 0.

## 3. Production build

Command: `npm run build` (tail)

```
✓ Compiled successfully in 4.5s
  Running TypeScript ...
  Collecting page data using 7 workers ...
  Generating static pages using 7 workers (0/7) ...
✓ Generating static pages using 7 workers (7/7)
  Finalizing page optimization ...

Route (app)
┌ ○ /
├ ○ /_not-found
├ ƒ /api/invoices
├ ƒ /api/invoices/[id]
├ ƒ /api/invoices/[id]/approve
├ ƒ /api/invoices/[id]/file
├ ƒ /api/invoices/[id]/reject
├ ƒ /invoices
└   /invoices/[id]
  └ ◐ /invoices/[id]
```

Notes: Next.js 16.5.3 has `cacheComponents: true`, which rejects route segment config
`export const runtime` and `export const dynamic`. Those were removed; route handlers use the
default Node.js runtime, and `/invoices` + `/invoices/[id]` use `export const instant = false`.

## 4. Database migration (local)

```
npx drizzle-kit generate --name init
2 tables
audit_log 5 columns 0 indexes 0 fks
invoices 17 columns 0 indexes 0 fks
[✓] Your SQL migration file ➜ drizzle\0000_init.sql 🚀

$env:TURSO_DATABASE_URL="file:./local.db"; $env:TURSO_AUTH_TOKEN=""
npx drizzle-kit migrate
[✓] migrations applied successfully!
```

## 5. Real Gemini extraction through the local API

Server: `npm run start -- -p 3100` (production build). `.env.local` supplies `GEMINI_API_KEY`,
`LLM_MODEL`; it also set `LLM_THINKING_LEVEL=low` (the provider logged `thinking: LOW`).

### 5a. Attempt 1 — Gemini 503 and a retry-wait bug (fixed)

```
thinking: LOW
Attempt 1 retryable: status: 503, wait: 5000s
```

The retry fallback returned milliseconds where seconds were expected, so the request would have
slept 5000 s instead of 5 s. Fixed in `lib/llmProvider.ts`, covered by
`lib/llmProvider.test.ts` (`getHttpRetryDelaySec(1, {}) === 5`, etc.). The hung request was
killed.

### 5b. Attempt 2 — 150 s timeout (raised to 240 s)

Command:
```
curl.exe -s --max-time 240 -w "`nHTTP %{http_code} in %{time_total}s`n" -F "file=@test-invoices/01_clean_gst_intrastate.pdf;type=application/pdf" http://localhost:3100/api/invoices
```

Output:
```
{"id":"8ee2b42a-9697-4aef-88ae-385e6cdc62b3","fileHash":"751f42b1e30265486f77d2ff9099ed5a3a80664860da51433babe46a5bc559af","vendorNameNormalized":"","invoiceNumberNormalized":"","totalAmount":0,"invoiceDate":"","verdict":"NEEDS_REVIEW","status":"extraction_failed"}
HTTP 201 in 150.996706s
```

Result: fail-toward-review worked (saved as `extraction_failed` / `NEEDS_REVIEW`), but 150 s was
too tight for this model. Timeout raised to 240 s; `extraction_failed` rows were excluded from
duplicate lookups so a retry is not blocked.

### 5c. Attempt 3 — 240 s timeout with `thinking: LOW`

Same curl command. Output:
```
{"id":"3a41e6b4-840b-4646-ba3b-6f589a3422f7","fileHash":"751f42b1e30265486f77d2ff9099ed5a3a80664860da51433babe46a5bc559af","vendorNameNormalized":"","invoiceNumberNormalized":"","totalAmount":0,"invoiceDate":"","verdict":"NEEDS_REVIEW","status":"extraction_failed"}
HTTP 201 in 240.896736s
```

The retry of the same bytes was **not** blocked as a duplicate (failed rows excluded) — the retry
fix worked.

### 5d. Attempt 4 — `LLM_THINKING_LEVEL=none` sent the literal `"none"` (fixed)

Server started with `$env:LLM_THINKING_LEVEL="none"`. Output:
```
{"id":"dd5eeb56-662c-4a9a-a9a3-4ec173e59af0","fileHash":"751f42b1e30265486f77d2ff9099ed5a3a80664860da51433babe46a5bc559af","vendorNameNormalized":"","invoiceNumberNormalized":"","totalAmount":0,"invoiceDate":"","verdict":"NEEDS_REVIEW","status":"extraction_failed"}
HTTP 201 in 26.365741s
```

`GET /api/invoices/dd5eeb56-662c-4a9a-a9a3-4ec173e59af0` showed the stored error:
```
Invalid value at 'generation_config.thinking_config.thinking_level' (type.googleapis.com/google.ai.generativelanguage.v1.ThinkingConfig.ThinkingLevel), "none"
```

Fixed: `"none"` (and unset) now omits `thinkingConfig` entirely, matching the reference script.

### 5e. Attempt 5 — real extraction of `01_clean_gst_intrastate.pdf` (PASS)

Server started with `$env:LLM_THINKING_LEVEL="none"` (logged `thinking: none (default)`).

```
curl.exe -s --max-time 280 -w "`nHTTP %{http_code} in %{time_total}s`n" -F "file=@test-invoices/01_clean_gst_intrastate.pdf;type=application/pdf" http://localhost:3100/api/invoices

{"id":"bc1ca8b5-f04d-4655-b73a-856150124162","fileHash":"751f42b1e30265486f77d2ff9099ed5a3a80664860da51433babe46a5bc559af","vendorNameNormalized":"kaveri stationers pvt ltd","invoiceNumberNormalized":"ks202627412","totalAmount":5281280,"invoiceDate":"2026-11-24","verdict":"SAFE_TO_APPROVE","status":"pending"}
HTTP 201 in 174.031690s
```

Detail check (`GET /api/invoices/bc1ca8b5-...`):
```
vendor: "Kaveri Stationers Pvt Ltd"
invoiceNumber: "KS/2026-27/0412"
date: "2026-11-24"
currency: "INR"
total: 52812.8
verdict: "SAFE_TO_APPROVE"
status: "pending"
checks: []
audit: [ { "action": "uploaded", "details": { "verdict": "SAFE_TO_APPROVE", ... } } ]
```
Extraction matched the expected ground truth for `01` (mixed 12%/18% GST lines, CGST+SGST).

### 5f. Exact duplicate `08_exact_duplicate_of_01.pdf` (PASS)

```
curl.exe -s -w "`nHTTP %{http_code} in %{time_total}s`n" -F "file=@test-invoices/08_exact_duplicate_of_01.pdf;type=application/pdf" http://localhost:3100/api/invoices

{"id":"56dd159b-3382-4102-af6f-d503655a9246","fileHash":"751f42b1e30265486f77d2ff9099ed5a3a80664860da51433babe46a5bc559af","vendorNameNormalized":"kaveri stationers pvt ltd","invoiceNumberNormalized":"ks202627412","totalAmount":5281280,"invoiceDate":"2026-11-24","verdict":"BLOCKED","status":"blocked","duplicateType":"fileHash"}
HTTP 201 in 0.068068s
```
Exact-file duplicate is caught before any LLM call (0.068 s). Audit trail for 08:
```
uploaded {"fileHash":"751f...59af","fileName":"08_exact_duplicate_of_01.pdf","verdict":"BLOCKED","duplicateType":"fileHash","duplicateOf":"bc1ca8b5-f04d-4655-b73a-856150124162"}
```

### 5g. Bug found during edit test: BLOCKED copy poisoned the original's re-check (fixed)

On the first build, `PATCH` on `01` (the original) returned:
```
verdict: "BLOCKED", status: "blocked",
checks: [
  "duplicate-file:error:This exact file was already uploaded",
  "duplicate-vendor-number:error:Duplicate: same vendor (Kaveri Stationers Pvt Ltd) and invoice number (KS/2026-27/0412) already exists. Previous invoice verdict: BLOCKED"
]
```
because the BLOCKED copy (08) was found by duplicate lookups. Fixed by excluding status `blocked`
(and `extraction_failed`) rows from duplicate lookups; regression test added in
`lib/invoiceService.test.ts` ("a BLOCKED duplicate copy does not make the original invoice's
re-check BLOCKED").

### 5h. Edit / approve / reject on the rebuilt server (PASS)

Local DB cleaned to contain only invoice `01` (deleted 3 test rows: 2 failed attempts + the
duplicate copy). Commands used `Invoke-RestMethod` against `http://localhost:3100`.

```
--- PATCH total -> 52812.81 (1 paise difference) ---
verdict=SAFE_TO_APPROVE status=pending

--- PATCH total -> 52813.80 (₹1 difference) ---
verdict=NEEDS_REVIEW status=pending
  [total-math] error: Total math error: subtotal(46790) + tax(6022.8) = 52812.8, expected total 52813.8

--- PATCH total -> 52812.8 (back) ---
verdict=SAFE_TO_APPROVE status=pending checks=0

--- approve 01 ---
status=approved verdict=SAFE_TO_APPROVE

--- reject 01 without reason ---
HTTP 400

--- reject 01 with reason ---
status=rejected verdict=SAFE_TO_APPROVE
```

Notes: the 1-paise edit stays SAFE because checks compare integer minor units with a 1-minor-unit
tolerance; the ₹1 edit flips to NEEDS_REVIEW with `total-math`. Approve/reject change only
`status`; the verdict is unchanged. Audit trail for 01 after these actions:
```
uploaded {"fileHash":"751f...59af","fileName":"01_clean_gst_intrastate.pdf","vendorName":"Kaveri Stationers Pvt Ltd","invoiceNumber":"KS/2026-27/0412","totalAmount":52812.8,"verdict":"SAFE_TO_APPROVE"}
edited {"edits":{"totalAmount":52812.81},"verdict":"BLOCKED","duplicateType":"fileHash"}
edited {"edits":{"totalAmount":52812.8},"verdict":"BLOCKED","duplicateType":"fileHash"}
rejected {"reason":"Smoke test rejection","verdictAtRejection":"BLOCKED"}
edited {"edits":{"totalAmount":52812.81},"verdict":"SAFE_TO_APPROVE"}
edited {"edits":{"totalAmount":52812.8},"verdict":"SAFE_TO_APPROVE"}
approved {"verdictAtApproval":"SAFE_TO_APPROVE","overrideReason":null}
rejected {"reason":"Smoke test rejection","verdictAtRejection":"SAFE_TO_APPROVE"}
```

### 5i. BLOCKED approve override + reject reason + bad file type (PASS)

Run on the first build (before the blocked-row exclusion fix; approve/reject logic unchanged):

```
--- approve 08 BLOCKED without override ---
{"error":"This invoice is BLOCKED. Approving it requires an explicit override reason."} HTTP 409

--- approve 08 BLOCKED with override ---
status=approved verdict=BLOCKED

--- reject 01 without reason ---
{"error":"A rejection reason is required."} HTTP 400

--- reject 01 with reason ---
status=rejected verdict=BLOCKED

--- bad type upload (package.json as application/json) ---
{"error":"Unsupported file type \"application/json\". Please upload a PDF, PNG or JPG file."} HTTP 415

--- 08 audit trail ---
uploaded {"fileHash":"751f...59af","fileName":"08_exact_duplicate_of_01.pdf","verdict":"BLOCKED","duplicateType":"fileHash","duplicateOf":"bc1ca8b5-f04d-4655-b73a-856150124162"}
approved {"verdictAtApproval":"BLOCKED","overrideReason":"Smoke test: vendor confirmed one-off reissue"}
```

### 5j. `06_math_error_total.pdf` via local API — NOT COMPLETED

Gemini returned 503 repeatedly during the upload; server log:
```
thinking: none (default)
Attempt 1 retryable: status: 503, wait: 5s
Attempt 2 retryable: status: 503, wait: 15s
Attempt 3 retryable: status: 503, wait: 30s
```
curl output:
```
HTTP 000 in 280.001652s
```
The client stopped at its 280 s limit while the server was still retrying. The retry backoff is
now visibly in seconds (5/15/30). `06` should be re-run when Gemini is less loaded; expected
`NEEDS_REVIEW` with `total-math` (the deterministic check for this is covered by tests, but the
real-model run through the API is NOT YET COMPLETE).

## 6. Git hygiene / secret scan

Command:
```
git log -p | Select-String -Pattern 'AIza|AQ\.Ab8|eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9'
git ls-files | Select-String -Pattern '\.env|\.db$|^\.next|^\.vercel'
```
Output: the only history matches are the literal checklist text `"AIza"` inside docs/README; no
key or token values. Tracked files matching env/db patterns: only `.env.example` (placeholders
only). `git status --short` is clean after the final commit.

Note: an untracked `.env.example` found during this work contained a real-looking Gemini key and
Turso token. It was never committed; it was replaced with placeholders before the first commit.
Those credentials should be rotated.

## 7. Not run yet

- `04_scan_noisy.jpg` real-model run — **NOT RUN YET** (expected NEEDS_REVIEW or SAFE depending
  on confidence).
- `06_math_error_total.pdf` real-model run through the API — **NOT COMPLETED** (Gemini 503 storm,
  see 5j).
- Turso production migration — **NOT RUN YET** (no credentials).
- Vercel deploy and deployed smoke test — **NOT RUN YET** (not deployed from here).
- Browser E2E test of the UI — **NOT RUN YET** (production build + API smoke test only).
