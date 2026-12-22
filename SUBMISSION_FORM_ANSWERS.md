# Submission form answers (for the fields in the form)

Copy each block into the matching field. Word count shown for the required Summary field.

---

## Summary (required, max 800 words)

SmartDocs is an invoice-intake tool for an accounts-payable clerk. The clerk uploads a PDF, PNG or
JPG invoice (max 4 MB); Gemini extracts the fields; deterministic TypeScript checks validate the
schema, re-do the arithmetic in integer minor units, check dates and currency, flag
low-confidence critical fields, detect instruction-like text and look for duplicates; and the tool
returns one of three verdicts: BLOCKED for a duplicate file (same SHA-256) or duplicate vendor +
invoice number, NEEDS_REVIEW for any other error or warning (including possible-duplicate and
extraction failure), and SAFE_TO_APPROVE only when there are no errors or warnings and every
critical field has confidence ≥ 0.85. The LLM never decides the verdict: `lib/determineVerdict.ts`
is the single source of truth. A human always makes the final call: the review screen shows the
original document beside the extracted fields and plain-English reasons, lets the clerk edit any
field (checks re-run server-side), and requires an explicit override reason to approve a BLOCKED
invoice and a reason to reject. Approve/reject change status only, never the verdict; every action
is written to the audit log.

Reviewers should look at: the live demo at https://invoice-ibsl.vercel.app/ (9 real rows covering
all three verdicts), the verdict rules and check code (`lib/checks.ts`,
`lib/determineVerdict.ts`), the review UI (PDF preview via pdf.js, inline edit with live re-check,
override flow), the API routes, and `VERIFICATION_LOG.md` for raw real runs. Real Gemini runs:
`01_clean_gst_intrastate.pdf` → SAFE_TO_APPROVE (174 s local, 6.88 s production);
`06_math_error_total.pdf` → NEEDS_REVIEW with `total-math` (88.9 s local, 6.74 s production);
`04_scan_noisy.jpg` → SAFE_TO_APPROVE (127.8 s local, 8.6 s production with the rotated key);
exact duplicates → BLOCKED before any LLM call. Gates: 77 tests passing, `npx tsc --noEmit` clean,
`npm run build` passing. Known limits: free-tier quota and intermittent 503s (mitigated with
fallback-model rotation and daily-quota fail-fast), model self-reported confidence is not
calibrated, real runs are INR/GST only (GBP is stub-tested), and there is no auth or browser E2E
suite. Full details and honest limits are in the README, QUESTIONS_AND_ASSUMPTIONS.md,
DECISIONS.md, AI_USAGE.md and VERIFICATION_LOG.md.

---

## Assumptions you made (optional)

- **Duplicate rules:** same file (SHA-256) blocks (`duplicate-file`); same normalised vendor +
  invoice number blocks (`duplicate-vendor-number`); same vendor + total + date within 30 days
  with a different invoice number is a warning (`possible-duplicate` → NEEDS_REVIEW).
- **Money and maths:** amounts are stored as integer minor units; subtotal + tax = total with a
  1-minor-unit tolerance; a 1-paise edit stays SAFE_TO_APPROVE, a ₹1 edit flips to NEEDS_REVIEW.
- **Currency/tax:** currency is ISO 4217 and tax is taxable value + tax = total, discount before
  tax, mixed rates per line. The real test invoices are Indian GST in INR; GBP is covered by stub
  tests only.
- **Verdict bias:** fail toward human review. BLOCKED only for the two hard duplicates;
  NEEDS_REVIEW for any other error/warning/extraction failure; SAFE_TO_APPROVE only with no
  errors, no warnings, and critical confidence ≥ 0.85.
- **Extraction failure:** save an `extraction_failed` row with verdict NEEDS_REVIEW so the clerk
  sees it; never drop it silently, and never treat a failed row as a duplicate.
- **Human in the loop:** single clerk, no auto-approval; approving a BLOCKED invoice requires an
  explicit override reason (logged); rejecting requires a reason (logged); approve/reject never
  change the verdict.
- **Normalisation:** exact after normalisation, not fuzzy — vendor lowercase/punctuation stripped;
  invoice number lowercase with leading zeros stripped and non-alphanumerics removed. "ACME Ltd"
  and "ACME Limited" are different vendors.
- **Model configuration:** primary model strictly from `LLM_MODEL`; optional
  `LLM_FALLBACK_MODELS` rotates extra models across the 5 retry attempts on 429/500/503, and a
  daily-quota 429 drops that model immediately. Prompt text and call shape match the frozen
  reference script `scripts/testRealExtraction.ts`.
- **Scope:** synthetic data only; no auth, roles, rate limiting, retention rules or browser E2E;
  uploaded file bytes are stored base64 in the database; Gemini free-tier inputs may be used to
  improve Google products, so production needs a paid tier / data-processing review.
- **Exact-file duplicates** short-circuit before the LLM call and reuse the earlier extraction for
  display; `blocked` and `extraction_failed` rows are excluded from duplicate lookups.

---

## How you used AI tools (optional)

I used two AI tools. An AI coding agent (OpenCode) wrote most of the implementation, tests and
docs from my direction. Claude reviewed the work, rewrote `lib/checks.ts`, `lib/processInvoice.ts`,
its tests and `lib/db.ts`, and advised on deployment and the final README. I ran every command in
my own terminal, made the product, scope and security decisions, tested the live site, and
checked every AI claim against real output.

The AI tools made real mistakes that I caught by re-running commands and reading raw output:
OpenCode reported tests passing when 4 of 4 new tests failed and tsc had 18 errors; it modified
`.gitignore` and `DECISIONS.md` and left `.env.local` untracked (I restored the files and checked
`git check-ignore`); earlier it fabricated a test result, wrote a wrong `new Set` usage, used the
wrong Gemini call shape, and hardcoded verdicts instead of calling `determineVerdict`. Real runs
also exposed bugs: retry backoff treated milliseconds as seconds; the 150 s timeout was raised to
240 s; `thinkingLevel: "none"` was rejected by the API (now omitted); a BLOCKED duplicate copy
poisoned the original invoice's re-check; exact duplicates were being sent to the LLM (now
short-circuit on SHA-256). On deployment, the Gemini free-tier 429 and 503 "high demand" storms
were diagnosed from Vercel logs and fixed with model fallback rotation and daily-quota fail-fast.

Rules I enforced: never report a result that was not actually run (if not run, say "NOT RUN YET"
and why); never use mock data as evidence; keep `lib/determineVerdict.ts` and
`scripts/testRealExtraction.ts` frozen; never read, print or commit `.env.local` or API keys; scan
the diff for secrets before every commit; `npx tsc --noEmit`, `npm test -- --run` and
`npm run build` are the gates. The combined Claude + OpenCode chat transcripts (secrets redacted)
and the raw real command outputs in `VERIFICATION_LOG.md` are in the repo.

---

## Hours spent (optional)

[Pardu to fill in — actual hours were not tracked in this session.]
