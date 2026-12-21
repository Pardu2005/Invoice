# Verification log

Only real runs are recorded here, with raw terminal output. Anything not executed is marked
`NOT RUN YET` with the reason. Dates are 2026-12-21, Windows PowerShell, Node.js, Next.js 16.5.3.

---

## 1. Unit + integration tests

Command: `npm test -- --run`

Output:

```
> invoice-extraction-tool@0.1.0 test
> vitest run --run


 RUN  v5.1.2 C:/Users/pardu/PycharmProjects/invoice-extraction-tool


 Test Files  5 passed (5)
      Tests  72 passed (72)
   Start at  17:47:01
   Duration  4.74s (import 55%, tests 38%, transform 5%, worker 2%)
```

Result: **PASS** — 5 files, 72 tests.

What is covered: deterministic checks and normalisation (`lib/checks.test.ts`), verdict rules
(`lib/determineVerdict.test.ts`), the full `processInvoice` pipeline with a temp SQLite DB and a
**stub provider used only in tests** (`lib/processInvoice.test.ts` — clean → SAFE_TO_APPROVE;
same bytes → BLOCKED duplicate-file without an LLM call; same vendor+number → BLOCKED
duplicate-vendor-number; provider throws → extraction_failed/NEEDS_REVIEW; same vendor+total+date
different number → NEEDS_REVIEW possible-duplicate; different number and date → SAFE_TO_APPROVE;
failed extraction does not block a retry), service layer (`lib/invoiceService.test.ts` —
re-check never matches itself, editing total flips to NEEDS_REVIEW with `total-math`, approve
BLOCKED requires override reason and logs it, reject requires reason and logs it, approve/reject
do not change verdict, list filters), and retry backoff units (`lib/llmProvider.test.ts`).

---

## 2. Type-check

Command: `npx tsc --noEmit`

Output: (no output)

Result: **PASS** — exit code 0, zero errors across the whole project.

---

## 3. Production build

Command: `npm run build`

Output (tail):

```
✓ Compiled successfully in 4.5s
  Running TypeScript ...
  Finished TypeScript ...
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

Result: **PASS**. (Build fixes made along the way: Next.js 16.5.3 with `cacheComponents` rejects
`export const runtime` and `export const dynamic`; route handlers rely on the default Node runtime
and the DB-backed pages use `export const instant = false`.)

---

## 4. Database migration

Commands:
```
$env:TURSO_DATABASE_URL="file:./local.db"; $env:TURSO_AUTH_TOKEN=""
npx drizzle-kit generate --name init
npx drizzle-kit migrate
```

Output:

```
2 tables
audit_log 5 columns 0 indexes 0 fks
invoices 17 columns 0 indexes 0 fks

[✓] Your SQL migration file ➜ drizzle\0000_init.sql 🚀
...
[✓] migrations applied successfully!
```

Result: **PASS** for local SQLite. Turso production migration: **NOT RUN YET** (no production
Turso credentials were provided; the `.env.example` that contained a Turso URL/token was
sanitised before commit and those credentials should be rotated).

---

## 5. Real Gemini extraction through the API (local production server)

Server: `npm run start -- -p 3100` (production build), using `.env.local` for `GEMINI_API_KEY`,
`LLM_MODEL` and thinking level (`thinking: LOW` logged by the provider).

### 5a. First attempt — 503 from Gemini + retry-wait bug (fixed)

```
thinking: LOW
Attempt 1 retryable: status: 503, wait: 5000s
```

The retry fallback returned milliseconds where seconds were expected, so the request would have
slept 5000 s instead of 5 s. Fixed in `lib/llmProvider.ts` and covered by `lib/llmProvider.test.ts`
(`getHttpRetryDelaySec(1, {}) === 5`, etc.). The hung request was killed.

### 5b. Second attempt — 150 s timeout (fixed)

Command:
```
curl.exe -s --max-time 240 -w "`nHTTP %{http_code} in %{time_total}s`n" -F "file=@test-invoices/01_clean_gst_intrastate.pdf;type=application/pdf" http://localhost:3100/api/invoices
```

Output:
```
{"id":"8ee2b42a-9697-4aef-88ae-385e6cdc62b3","fileHash":"751f42b1e30265486f77d2ff9099ed5a3a80664860da51433babe46a5bc559af","vendorNameNormalized":"","invoiceNumberNormalized":"","totalAmount":0,"invoiceDate":"","verdict":"NEEDS_REVIEW","status":"extraction_failed"}
HTTP 201 in 150.996706s
```

Result: **PASS for fail-toward-review behaviour** — the timeout produced a saved
`extraction_failed` row with verdict `NEEDS_REVIEW` instead of crashing or approving. The
150 s timeout was too tight for this model, so it was raised to 240 s (within the 300 s Vercel
Hobby limit), and `extraction_failed` rows were excluded from duplicate lookups so a retry of the
same file is not blocked as a duplicate.

### 5c. Third attempt — 240 s timeout with local `LLM_THINKING_LEVEL` (LOW)

Command: same curl upload of `01_clean_gst_intrastate.pdf` against the rebuilt server
(`thinking: LOW` logged from `.env.local`).

Output:
```
{"id":"3a41e6b4-840b-4646-ba3b-6f589a3422f7","fileHash":"751f42b1e30265486f77d2ff9099ed5a3a80664860da51433babe46a5bc559af","vendorNameNormalized":"","invoiceNumberNormalized":"","totalAmount":0,"invoiceDate":"","verdict":"NEEDS_REVIEW","status":"extraction_failed"}
HTTP 201 in 240.896736s
```

Result: **PASS for fail-toward-review** — saved as `extraction_failed` / `NEEDS_REVIEW` again.
The retry of the same bytes was **not** blocked as a duplicate (the earlier failed rows were
excluded), confirming the retry fix. With `thinkingLevel: "low"` the model did not answer within
240 s on this run.

### 5d. Fourth attempt — same real upload with `LLM_THINKING_LEVEL=none`

See the section below (filled in after the run completes).

### 5e. Final smoke test

**PENDING — filled in below after the real run finishes.**
