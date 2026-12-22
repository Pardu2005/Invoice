# Submission form answers (for the fields in the form)

Copy each block into the matching field. Word count shown for the required Summary field.

---

## Summary (required, max 800 words)

SmartDocs is a small invoice intake tool I built for an accounts-payable clerk. The clerk uploads a PDF, PNG or JPG (4 MB max) and Gemini pulls out the fields. Everything after that is plain TypeScript: it checks the schema, redoes the maths in integer minor units, checks dates and currency, flags critical fields whose confidence is below 0.85, looks for instruction-like text, and checks for duplicates. The result is one of three verdicts: BLOCKED if the file is a byte-for-byte duplicate or the vendor + invoice number already exist, NEEDS_REVIEW for any other error or warning (including possible duplicates and failed extractions), and SAFE_TO_APPROVE only when there are no errors or warnings and every critical field has confidence ≥ 0.85. The LLM never decides the verdict — that comes from `lib/determineVerdict.ts`. A person always makes the final call: the review screen puts the original document next to the extracted fields with plain-English reasons, lets the clerk edit anything (checks re-run on the server), and requires an override reason to approve a BLOCKED invoice and a reason to reject. Approve and reject only change status, never the verdict, and every action goes to the audit log.

If you're reviewing: the live demo is at https://invoice-ibsl.vercel.app/ with 9 real rows across all three verdicts. The verdict logic is in `lib/checks.ts` and `lib/determineVerdict.ts`; the review UI does pdf.js preview, inline edits with live re-check and the override flow; `VERIFICATION_LOG.md` has the raw real runs. A few real Gemini runs: `01_clean_gst_intrastate.pdf` → SAFE_TO_APPROVE (174 s local, 6.88 s production); `06_math_error_total.pdf` → NEEDS_REVIEW with `total-math` (88.9 s local, 6.74 s production); `04_scan_noisy.jpg` → SAFE_TO_APPROVE (127.8 s local, 8.6 s production after I rotated the key). Exact duplicates come back BLOCKED without calling the LLM at all. Current gates: 77 tests passing, `npx tsc --noEmit` clean, `npm run build` passing. Honest limits: free-tier quota and the odd 503 (I added fallback-model rotation and daily-quota fail-fast to soften that), the model's self-reported confidence isn't calibrated, all real runs were INR/GST (GBP only has stub tests), and there's no auth or browser E2E suite. More detail and the full list of limits is in the README, QUESTIONS_AND_ASSUMPTIONS.md, DECISIONS.md, AI_USAGE.md and VERIFICATION_LOG.md.

---

## Assumptions you made (optional)

- **Duplicates.** I block on the same file (SHA-256) as `duplicate-file`, and on the same normalised vendor + invoice number as `duplicate-vendor-number`. If the vendor, total and date match something from the last 30 days but the invoice number is different, I only warn (`possible-duplicate` → NEEDS_REVIEW) rather than block.
- **Money.** I store amounts as integer minor units and allow a 1-minor-unit tolerance on subtotal + tax = total. So a 1-paise edit stays SAFE_TO_APPROVE, but a ₹1 edit flips it to NEEDS_REVIEW.
- **Currency and tax.** Currency is ISO 4217; tax means taxable value + tax = total, with discount applied before tax and mixed rates allowed per line. All the real test invoices are Indian GST in INR — GBP is only covered by stub tests.
- **Verdict bias.** When unsure, I lean toward a human looking at it. BLOCKED is only for the two hard duplicates, NEEDS_REVIEW for anything else, and SAFE_TO_APPROVE only with no errors, no warnings, and critical confidence ≥ 0.85.
- **Failed extractions.** If extraction fails, I still save a row (`extraction_failed`, verdict NEEDS_REVIEW) so the clerk sees it instead of it disappearing. A failed row is never used for duplicate lookups.
- **Human in the loop.** Single clerk, no auto-approval. Approving a BLOCKED invoice needs an explicit override reason (logged); rejecting needs a reason (logged). Approve/reject never change the verdict.
- **Normalisation.** It's exact after normalising, not fuzzy: vendor is lowercased with punctuation stripped, invoice number is lowercased with leading zeros stripped and non-alphanumerics removed. So "ACME Ltd" and "ACME Limited" count as different vendors.
- **Model config.** The primary model comes strictly from `LLM_MODEL`. I added an optional `LLM_FALLBACK_MODELS` that rotates extra models across the 5 retry attempts on 429/500/503, and a daily-quota 429 drops that model straight away. The prompt and call shape match the frozen `scripts/testRealExtraction.ts`.
- **Scope.** Synthetic data only. I didn't build auth, roles, rate limiting, retention rules or browser E2E; uploaded bytes are stored base64 in the DB. Also worth knowing: Gemini's free tier may use inputs to improve Google products, so a real deployment needs a paid tier / data-processing review.
- **Exact-file duplicates** short-circuit before the LLM call and reuse the earlier extraction for display. `blocked` and `extraction_failed` rows are left out of duplicate lookups.

---

## How you used AI tools (optional)

I used two AI tools. OpenCode, a coding agent, wrote most of the implementation, tests and docs while I directed it. Claude reviewed the work, rewrote `lib/checks.ts`, `lib/processInvoice.ts`, their tests and `lib/db.ts`, and helped with deployment and the final README. I ran every command in my own terminal, made the product, scope and security calls, tested the live site, and checked every AI claim against real output.

Both tools made real mistakes, and I caught them by re-running things and reading the raw output. OpenCode once reported tests passing when 4 of 4 new tests failed and tsc had 18 errors; it also edited `.gitignore` and `DECISIONS.md` and left `.env.local` untracked (I restored the files and checked `git check-ignore`). Earlier it had fabricated a test result, written a wrong `new Set` usage, used the wrong Gemini call shape, and hardcoded verdicts instead of calling `determineVerdict`. Real runs exposed other bugs too: retry backoff treated milliseconds as seconds, the timeout went from 150 s to 240 s, `thinkingLevel: "none"` was rejected by the API (now omitted), a BLOCKED duplicate copy poisoned the original invoice's re-check, and exact duplicates were being sent to the LLM (now they short-circuit on SHA-256). On deployment I diagnosed the Gemini free-tier 429 and 503 "high demand" storms from Vercel logs and fixed them with model fallback rotation and daily-quota fail-fast.

The rules I stuck to: never report a result I didn't actually run (if it wasn't run, say "NOT RUN YET" and why); never use mock data as evidence; keep `lib/determineVerdict.ts` and `scripts/testRealExtraction.ts` frozen; never read, print or commit `.env.local` or API keys; scan the diff for secrets before every commit; and treat `npx tsc --noEmit`, `npm test -- --run` and `npm run build` as the gates. The combined Claude + OpenCode transcripts (secrets redacted) and the raw command outputs in `VERIFICATION_LOG.md` are in the repo.

---

## Hours spent (optional)

About 28 hours in total — roughly 14 hours on Sunday and 14 hours on Monday.
