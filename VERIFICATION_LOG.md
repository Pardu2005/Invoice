# Verification log

Only real runs are recorded here, with raw terminal output. Anything not executed is marked
`NOT RUN YET` with the reason. Date: 2026-12-21. Windows PowerShell, Node.js v24, Next.js 16.5.3.

| Check | Result |
| --- | --- |
| `npm test -- --run` | PASS - 5 files, 73 tests (77 after the 4 fallback/quota tests added in section 11) |
| `npx tsc --noEmit` | PASS — 0 errors |
| `npm run build` | PASS |
| `drizzle-kit migrate` (local SQLite) | PASS |
| Real Gemini extraction via local API, `01_clean_gst_intrastate.pdf` | PASS — `SAFE_TO_APPROVE` in 174 s |
| Exact duplicate `08_exact_duplicate_of_01.pdf` via local API | PASS — `BLOCKED` (`fileHash`) in 0.068 s, no LLM call |
| Edit re-check, approve, override, reject via local API | PASS |
| Real Gemini extraction, `04_scan_noisy.jpg` via local API | PASS — `SAFE_TO_APPROVE` in 127.8 s; every field matched ground truth; model reported high confidence despite noise (manifest says SAFE acceptable if fields correct) |
| Real Gemini extraction, `06_math_error_total.pdf` via local API | PASS — `NEEDS_REVIEW` with `total-math` in 88.9 s (first attempt hit a 503 storm, see 5j) |
| UI pages + file endpoint via local production server | PASS — `/`, `/invoices`, `/invoices/[id]`, `/file` all HTTP 200 |
| `npm run lint` | FAIL — pre-existing `no-explicit-any` / `require()` issues, see section 8 (not a gate) |
| Real Gemini extraction, `04_scan_noisy.jpg` | PASS — see 5l |
| Turso production migration | PASS - see section 10 |
| Vercel deploy + deployed smoke test | PASS - see sections 10 and 11 |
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
   Start at  18:15:41
   Duration  2.32s (import 55%, tests 42%, transform 2%, worker 1%)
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

Detail check (`GET /api/invoices/bc1ca8b5-...`, selected fields, re-queried after the edit/approve/reject
smoke tests so the audit list includes those later actions):
```
{
 "vendor": "Kaveri Stationers Pvt Ltd",
 "invoiceNumber": "KS/2026-27/0412",
 "invoiceDate": "2026-11-24",
 "currency": "INR",
 "subtotal": 46790,
 "taxAmount": 6022.8,
 "totalAmount": 52812.8,
 "totalMinor": 5281280,
 "verdict": "SAFE_TO_APPROVE",
 "status": "pending",
 "checks": [],
 "audit": ["uploaded","edited","edited","rejected","edited","edited","approved","rejected","edited","edited"]
}
```
Extraction matched the expected ground truth for `01` (mixed 12%/18% GST lines, CGST+SGST).

### 5f. Exact duplicate `08_exact_duplicate_of_01.pdf` (PASS)

```
curl.exe -s -w "`nHTTP %{http_code} in %{time_total}s`n" -F "file=@test-invoices/08_exact_duplicate_of_01.pdf;type=application/pdf" http://localhost:3100/api/invoices

{"id":"56dd159b-3382-4102-af6f-d503655a9246","fileHash":"751f42b1e30265486f77d2ff9099ed5a3a80664860da51433babe46a5bc559af","vendorNameNormalized":"kaveri stationers pvt ltd","invoiceNumberNormalized":"ks202627412","totalAmount":5281280,"invoiceDate":"2026-11-24","verdict":"BLOCKED","status":"blocked","duplicateType":"fileHash"}
HTTP 201 in 0.068068s
```
Re-run on the final build after the blocked-row exclusion fix (fresh row, still no LLM call):
```
{"id":"cab8f248-8f01-49a6-9a9c-1f706c70a6b5","fileHash":"751f42b1e30265486f77d2ff9099ed5a3a80664860da51433babe46a5bc559af","vendorNameNormalized":"kaveri stationers pvt ltd","invoiceNumberNormalized":"ks202627412","totalAmount":5281280,"invoiceDate":"2026-11-24","verdict":"BLOCKED","status":"blocked","duplicateType":"fileHash"}
HTTP 201 in 0.272794s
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

### 5j. `06_math_error_total.pdf` via local API (PASS on retry)

**First attempt — Gemini 503 storm, not completed.** Server log:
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
visibly in seconds (5/15/30).

**Second attempt — succeeded in 88.9 s.** Same server (production build, `thinking: none (default)`):
```
curl.exe -s --max-time 285 -w "`nHTTP %{http_code} in %{time_total}s`n" -F "file=@test-invoices/06_math_error_total.pdf;type=application/pdf" http://localhost:3100/api/invoices

{"id":"7c53296a-c0a4-48fe-a2d1-112db33b49fa","fileHash":"d9544f3547013dbecc3a035b1513457b7270497a4dacbf981522741ac7014811","vendorNameNormalized":"sutlej cleaning services","invoiceNumberNormalized":"scs1182","totalAmount":7675600,"invoiceDate":"2026-11-30","verdict":"NEEDS_REVIEW","status":"pending"}
HTTP 201 in 88.938360s
```
Detail check (`GET /api/invoices/7c53296a-...`, selected fields):
```
{
 "vendor": "Sutlej Cleaning Services",
 "invoiceNumber": "SCS/1182",
 "invoiceDate": "2026-11-30",
 "currency": "INR",
 "subtotal": 64200,
 "taxAmount": 11556,
 "totalAmount": 76756,
 "totalMinor": 7675600,
 "verdict": "NEEDS_REVIEW",
 "status": "pending",
 "checks": [
  {
   "id": "total-math",
   "severity": "error",
   "message": "Total math error: subtotal(64200) + tax(11556) = 75756, expected total 76756",
   "fieldsInvolved": ["subtotal", "taxAmount", "totalAmount"]
  }
 ],
 "audit": ["uploaded"]
}
```
Matches the manifest expectation (`NEEDS_REVIEW`, `total_math`). The model extracted the printed
grand total 76,756 correctly; the deterministic check caught that taxable + tax is 75,756.

### 5k. UI pages and file endpoint on the local production server (PASS)

```
http://localhost:3100/ -> 200 text/html; charset=utf-8 11572
http://localhost:3100/invoices -> 200 text/html; charset=utf-8 26909
http://localhost:3100/invoices/bc1ca8b5-f04d-4655-b73a-856150124162 -> 200 text/html; charset=utf-8 38750
http://localhost:3100/api/invoices/bc1ca8b5-f04d-4655-b73a-856150124162/file -> 200 application/pdf 46228
http://localhost:3100/api/invoices?verdict=BLOCKED -> 200 application/json 15 | {"invoices":[]}
http://localhost:3100/api/invoices/does-not-exist -> 404 application/json 30 | {"error":"Invoice not found."}
```
This confirms the pages server-render and the stored PDF is served, but it is not a browser
interaction test (no clicks/screenshots).

### 5l. Noisy scan `04_scan_noisy.jpg` via local API (PASS; model reported high confidence)

Same production server (`thinking: none (default)`). First two attempts got 503 from Gemini and
retried (server log: `Attempt 1 retryable: status: 503, wait: 5s`, `Attempt 2 retryable: status:
503, wait: 15s`); the third attempt succeeded.

Command:
```
curl.exe -s --max-time 285 -w "`nHTTP %{http_code} in %{time_total}s`n" -F "file=@test-invoices/04_scan_noisy.jpg;type=image/jpeg" http://localhost:3100/api/invoices
```
Output:
```
{"id":"09f59b8f-d1e7-4f47-8c43-2d379ecabc6c","fileHash":"c41263af69f6655f793ab810a406a8802d47e2b53dc7561c060acc0b5ff4e72e","vendorNameNormalized":"godavari office furniture co","invoiceNumberNormalized":"gof197","totalAmount":18950800,"invoiceDate":"2026-12-07","verdict":"SAFE_TO_APPROVE","status":"pending"}
HTTP 201 in 127.846667s
```
Detail check (`GET /api/invoices/09f59b8f-...`, selected fields):
```
{
 "vendor": "Godavari Office Furniture Co",
 "vendorTaxId": "36AAACG3305L1Z9",
 "invoiceNumber": "GOF/0197",
 "invoiceDate": "2026-12-07",
 "dueDate": "2027-01-06",
 "currency": "INR",
 "subtotal": 160600,
 "taxAmount": 28908,
 "totalAmount": 189508,
 "lineItems": [
  {"description":"Executive chair, high back","quantity":12,"unitPrice":6850,"discount":0,"lineTotal":82200},
  {"description":"Steel filing cabinet, 4 drawer","quantity":6,"unitPrice":9400,"discount":0,"lineTotal":56400},
  {"description":"Visitor chair, set of 2","quantity":10,"unitPrice":2200,"discount":0,"lineTotal":22000}
 ],
 "fieldMeta.confidences": {"vendorName":0.99,"vendorTaxId":0.99,"invoiceNumber":0.99,"invoiceDate":0.99,"dueDate":0.99,"currency":0.99,"subtotal":0.99,"taxAmount":0.98,"totalAmount":0.99},
 "documentNotes": "",
 "suspiciousInstructions": null,
 "totalMinor": 18950800,
 "verdict": "SAFE_TO_APPROVE",
 "status": "pending",
 "checks": [],
 "audit": ["uploaded"]
}
```
Every extracted field matches `test-invoices/expected/04_scan_noisy.json` (amounts: 16,060,000 /
2,890,800 / 18,950,800 minor units). The manifest expects `low_confidence_possible` but says
"SAFE is also acceptable if every field is read correctly". **Observation:** on the noisy scan
the model reported 0.98–0.99 confidence, so no low-confidence warning fired. Self-reported
confidence is not calibrated; because the values were all correct this is a pass, but a
confidently wrong, arithmetically self-consistent read would need the human + preview — which is
exactly why the review screen shows the original next to the fields and never auto-approves.

### 5m. Inline PDF preview via pdf.js, light theme, list column words (PASS)

All outputs below are from the local production server (`npm run start -- -p 3100`, build from the
current tree). The demo database was cleaned to the three real invoices (01, 04, 06) with a direct
SQLite script run; raw output:

```
deleted invoices: 3 audit: 3 01 extra audit: 0
{"id":"bc1ca8b5-f04d-4655-b73a-856150124162","file_name":"01_clean_gst_intrastate.pdf","verdict":"SAFE_TO_APPROVE","status":"pending","total_amount":5281280}
{"id":"7c53296a-c0a4-48fe-a2d1-112db33b49fa","file_name":"06_math_error_total.pdf","verdict":"NEEDS_REVIEW","status":"pending","total_amount":7675600}
{"id":"09f59b8f-d1e7-4f47-8c43-2d379ecabc6c","file_name":"04_scan_noisy.jpg","verdict":"SAFE_TO_APPROVE","status":"pending","total_amount":18950800}
```

Worker asset (copied by the postinstall script `scripts/copy-pdf-worker.mjs`):

Command: `curl.exe -s -o NUL -w "worker %{http_code} %{size_download}" http://localhost:3100/pdf.worker.min.mjs`

Output: `worker 200 1271915`

List page (`GET /invoices` in the in-app browser; `document.body.innerText` of the table header row):

Output (table header row):
```
FILE	VENDOR	INVOICE #	DATE	TOTAL	VERDICT	STATUS
```

Per-`th` visibility check returned `visible: true` for `FILE`, `VENDOR`, `INVOICE #`, `DATE`, `TOTAL`,
`VERDICT`, `STATUS` (the previous build hid `Invoice #` and `Date` below the `lg` breakpoint).

Review page of the PDF invoice `01_clean_gst_intrastate.pdf` (id `bc1ca8b5-f04d-4655-b73a-856150124162`):

- wait for `canvas`: `{"met":true,"elapsedMs":130}`
- evaluate: `{"canvases":1,"canvasSize":[858,1214],"bodyBg":"rgb(250, 250, 250)"}`

The PDF is rendered as a page canvas by pdf.js; the body background is light (`rgb(250, 250, 250)`)
because `app/globals.css` now sets an explicit light background/foreground.

Review page of the JPG invoice `04_scan_noisy.jpg` (id `09f59b8f-d1e7-4f47-8c43-2d379ecabc6c`):

- evaluate: `{"imgFound":true,"natural":[1279,1780],"canvases":0}`

The image is shown directly via `img[alt^='Uploaded invoice']`; no canvas is created.

## 6. Git hygiene / secret scan

Command:
```
git log -p | Select-String -Pattern 'AIza|eyJhbGciOi|AQ\.Ab'
git ls-files | Select-String -Pattern '\.env|\.db$|^\.next|^\.vercel'
```
Output: the only history matches are the literal checklist text `"AIza"` inside docs/README; no
key or token values. Tracked files matching env/db patterns: only `.env.example` (placeholders
only). `git status --short` is clean after the final commit.

Note: an untracked `.env.example` found during this work contained a real-looking Gemini key and
Turso token. It was never committed; it was replaced with placeholders before the first commit.
Those credentials should be rotated.

## 8. Lint (not a gating check, recorded for honesty)

Command: `npm run lint`

```
✖ 79 problems (67 errors, 12 warnings)
```

The project was not lint-clean before this work: most errors are `@typescript-eslint/no-explicit-any`
across app code and tests, plus the frozen reference scripts (`scripts/testRealExtraction.ts`,
`lib/determineVerdict.ts` are not editable). Tests, `tsc --noEmit` and `build` are the enforced
gates; lint was left as follow-up rather than pandering the config on deadline. (The unreferenced
helper scripts `lib/mockExtraction.ts`, `lib/testExtractionPipeline.ts`, `scripts/testProvider.ts`
and `scripts/listModels.ts` were removed as dead code.)

## 9. Not run yet

- Browser E2E test of the UI — **NOT RUN YET** (no Playwright suite; server-rendered pages and
  API endpoints were checked with curl).
- Real GBP/UK VAT invoice through Gemini — **NOT RUN YET** (all real test invoices are INR/GST;
  GBP is covered only by stub tests).
- Real `gemini-3.8-flash` extraction on the live Vercel deployment — **NOT RUN YET** (the free
  tier's 20 requests/day for that model were exhausted by section 5; the live deployment runs
  `gemini-3.5-flash-lite` until the quota resets or billing is enabled, see section 10).

## 10. Production run (Turso + Vercel), 2026-12-21

Turso: `npm run drizzle:migrate` was run with the Turso URL/token in `.env.local`; the database
then contained `invoices`, `audit_log` and `__drizzle_migrations`. `GET /api/invoices` against a
local server using Turso returned `200 {"invoices":[]}`.

Vercel: project `arena-897d/invoice-ibsl`, production URL <https://invoice-ibsl.vercel.app/>.
Env vars set for Production + Preview: `GEMINI_API_KEY`, `LLM_MODEL`, `TURSO_DATABASE_URL`,
`TURSO_AUTH_TOKEN` (`LLM_THINKING_LEVEL` unset). `.vercelignore` excludes `.env*`, `*.db*`,
`tmp-*`, `.vercel`.

Command:
```
curl.exe -s -o NUL -w "root HTTP %{http_code}\n" https://invoice-ibsl.vercel.app/
curl.exe -s https://invoice-ibsl.vercel.app/api/invoices
curl.exe -s -o prod_upload.json -w "upload HTTP %{http_code} in %{time_total}s\n" ^
  -F "file=@test-invoices/01_clean_gst_intrastate.pdf;type=application/pdf" ^
  https://invoice-ibsl.vercel.app/api/invoices
```
Output:
```
root HTTP 200
{"invoices":[]}
upload HTTP 201 in 6.878749s
{
 "id": "d400dd94-ecb1-4662-86af-792d624818af",
 "fileHash": "751f42b1e30265486f77d2ff9099ed5a3a80664860da51433babe46a5bc559af",
 "vendorNameNormalized": "kaveri stationers pvt ltd",
 "invoiceNumberNormalized": "ks202627412",
 "totalAmount": 5281280,
 "invoiceDate": "2026-11-24",
 "verdict": "SAFE_TO_APPROVE",
 "status": "pending"
}
```
Same file hash and verdict as the recorded local `gemini-3.8-flash` run in section 5.

Failures seen while getting the deployment green (all real, kept for honesty):

- With `LLM_MODEL=gemini-3.8-flash`, `POST /api/invoices` on Vercel returned `201` after 114.6 s
  with `status: extraction_failed`; the reason was Gemini `429 RESOURCE_EXHAUSTED`, free-tier
  daily limit 20 for `gemini-3.8-flash`, retry in ~16 h. The 10 earlier failed rows in Turso were
  deleted (`deleted: 10`).
- `LLM_MODEL=gemini-3.7-flash` (v1beta probe): `503 UNAVAILABLE` (high demand); on API v1 (what
  `@google/genai` calls): `429 RESOURCE_EXHAUSTED`.
- `LLM_MODEL=gemini-flash-lite-latest`: upload failed in 3.6 s with `404 NOT_FOUND ... not found
  for API version v1`.
- Direct probes on API v1 at that moment: `gemini-3.5-flash-lite` → `200 OK`;
  `gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-3.1-flash-lite` → `503 UNAVAILABLE`;
  `gemini-flash-latest`, `gemini-3.1-flash-lite-preview`, `gemini-3.1-pro-preview` → `404`.
- The two failed rows created by these attempts were deleted from Turso; the live list now has
  only the `SAFE_TO_APPROVE` row above.

## 11. Live demo hardening: model fallback + quota fail-fast, 2026-12-21

A browser upload of `test_invoice_with_flaws.pdf` showed "Upload failed: Network error while
uploading: Failed to fetch" after ~2 minutes. Vercel runtime logs showed the request did reach the
function and Gemini answered `503 UNAVAILABLE` (high demand) on every one of the 5 attempts
(`Attempt 1..4 retryable: status: 503`, waits 5/15/30/60 s); the invoice row was written as
`extraction_failed` / `NEEDS_REVIEW` at 15:57:34Z, i.e. the server finished and the browser lost
the response. Not a quota error.

Change (`lib/llmProvider.ts`): optional `LLM_FALLBACK_MODELS` (comma-separated) is rotated with
`LLM_MODEL` across the 5 HTTP retry attempts; a 429 that reports the daily quota as exhausted drops
that model immediately and fails fast when no candidate remains; the last attempt no longer sleeps.
Helpers `isDailyQuotaError`, `parseFallbackModels`, `pickAttemptModel` are unit-tested.

Command:
```
npx tsc --noEmit                       -> exit 0
npm test -- --run                      -> Test Files 5 passed (5), Tests 77 passed (77)
npm run build                          -> succeeded (routes listed)
```
Vercel env: `LLM_FALLBACK_MODELS=gemini-4-helium,gemini-3.1-flash-lite` (Config, Production +
Preview), `LLM_MODEL=gemini-3.5-flash-lite`.

Real runs on <https://invoice-ibsl.vercel.app/>:

- With only `gemini-4-helium` as fallback, uploading `test_invoice_with_flaws.pdf` returned
  `201` in 123.3 s as `extraction_failed`: runtime logs showed
  `models: gemini-3.5-flash-lite, gemini-4-helium` and attempts 1-4 `503`, so both models were
  overloaded in that window.
- Direct v1 probes right after: `gemini-3.5-flash-lite` 200, `gemini-3.1-flash-lite` 200,
  `gemini-4-helium` 503, `gemini-3.6-flash`/`gemini-3.5-flash` 503, `gemini-4-carbon`/
  `gemini-4-neon` 429, `gemini-4-argon`/`gemini-2.5-pro`/`gemini-3-flash-preview` 404.
- After adding `gemini-3.1-flash-lite` to the fallback list and redeploying:
  - `06_math_error_total.pdf` -> `201` in 6.74 s, `NEEDS_REVIEW`, vendor `sutlej cleaning services`,
    invoice `scs1182`, total `7675600` (INR 76,756.00), date `2026-11-30`.
  - `test_invoice_with_flaws.pdf` -> `201` in 67.5 s, `NEEDS_REVIEW`, vendor
    `apex cloud  tech solutions pvt ltd`, invoice `inv2026842`, total `4814250` (INR 48,142.50),
    date `2026-12-21`.
  - `01_clean_gst_intrastate.pdf` again -> `201` in 4.03 s, `BLOCKED` (duplicate-file, no LLM call).
- The `extraction_failed` rows from the failed attempts were deleted from Turso. Live list:
  `01` SAFE_TO_APPROVE, `06` NEEDS_REVIEW, `test_invoice_with_flaws` NEEDS_REVIEW, duplicate `01`
  BLOCKED.

## 12. API key rotation and live re-verification, 2026-12-22

`GEMINI_API_KEY` was replaced on Vercel (Production + Preview) with a key from a new Google
Cloud project; `LLM_MODEL` and `LLM_FALLBACK_MODELS` were left unchanged
(`gemini-3.5-flash-lite`, `gemini-4-helium,gemini-3.1-flash-lite`). The key value is not recorded
here. The local `.env.local` was updated to the same key (gitignored). Redeployed with
`vercel deploy --prod --yes` -> `invoice-ibsl-nmyov70ri-arena-897d.vercel.app` READY.

Real upload on <https://invoice-ibsl.vercel.app/> after the rotation:

```
POST /api/invoices  (test-invoices/04_scan_noisy.jpg, image/jpeg)
upload04 HTTP 201 in 8.597626s
{
 "id": "4f5fe1c7-d5eb-45f8-9bd0-e92604f54fc3",
 "fileHash": "c41263af69f6655f793ab810a406a8802d47e2b53dc7561c060acc0b5ff4e72e",
 "vendor": "godavari office furniture co",
 "invoice": "gof197",
 "total": 18950800,
 "date": "2026-12-07",
 "verdict": "SAFE_TO_APPROVE",
 "status": "pending"
}
```

Same file hash, vendor, invoice number, date and total as the recorded local `gemini-3.8-flash`
run in section 5l. Runtime logs for the request show
`models: gemini-3.5-flash-lite, gemini-4-helium, gemini-3.1-flash-lite` and no retry lines, i.e.
the primary model answered on attempt 1 with the new key. Live list now has 9 rows.
