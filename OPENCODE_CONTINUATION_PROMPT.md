# CONTINUATION PROMPT FOR OPENCODE: read fully before touching anything

You are continuing a project already in progress. The original MASTER_PROMPT_invoice_tool.md still applies (stack, data model, checks, UI, security, docs). This prompt tells you the CURRENT STATE and the NEXT TASKS. Where they conflict, this prompt wins.

---

## 0. NON-NEGOTIABLE RULES

1. **NEVER simulate, invent, or "expect" output.** Every result you report must be the raw terminal output of a command you actually ran. If you could not run it, write `NOT RUN` and why. (Earlier in this project an agent reported results for invoices that did not exist. That is the one thing that can sink this submission.)
2. **Do not use `lib/mockExtraction.ts` as evidence of anything.** Mock data can only be used inside unit tests.
3. **Frozen files: do NOT edit** `scripts/testRealExtraction.ts` and `lib/determineVerdict.ts`. They are verified against real runs. If you believe one has a bug, STOP and tell me with proof; do not change it.
4. **Targeted changes only.** No rewrites, no restructuring, no renaming, no new dependencies without telling me why. Small commits (conventional commits).
5. **Secrets:** never read, print, log, or commit `.env.local` or any API key. `.gitignore` must contain `.env*` (except `.env.example`), `*.db`, `node_modules`, `.next`, `.vercel`. Before every commit run `git status` and confirm no secret or database file is staged.
6. **No personal data in the repo.** Only synthetic invoices (in `test-invoices/`). Never add any real order/invoice PDF.
7. **After EVERY task** report: (a) command run, (b) raw output, (c) PASS/FAIL, (d) what could still go wrong. No summaries of effort.
8. **Whole-project type check, not single-file:** `npx tsc --noEmit`. Zero errors required before you call a task done.
9. **STOP at every STOP gate** and wait for me to type "continue".
10. If a requirement is ambiguous, write the assumption in `DECISIONS.md` and tell me. Never silently guess on anything that affects a verdict.

---

## 1. CURRENT STATE (verified by real runs)

- Stack: Next.js (App Router) + TS + Tailwind, Drizzle ORM, Turso (libSQL; local file DB in dev), Zod v4, Vitest, Gemini via `@google/genai`, model `gemini-3.8-flash` (set by `LLM_MODEL` in `.env.local`), Vercel Hobby deploy. Windows/PowerShell, Node 24.
- Design principle: **LLM only extracts. Deterministic code verifies. Fail toward human review. A human makes the final call.**
- Verdicts: `BLOCKED` (duplicate file hash, duplicate vendor+normalised invoice number, unextractable) / `NEEDS_REVIEW` (any other error or any warning) / `SAFE_TO_APPROVE` (no errors, no warnings, critical fields confidence >= 0.85).
- Money = integer minor units only. Never float math.
- **Real Gemini results so far:**
  - `01_clean_gst_intrastate.pdf`: all fields correct, SAFE_TO_APPROVE (correct). ~31 to 43 s per call.
  - `06_math_error_total.pdf`: extraction correct (printed total 76,756 vs real 75,756), `[total-math]` error raised. Verdict WAS wrongly SAFE_TO_APPROVE because `determineVerdict` used `new Set(a, b, c)` (which takes one iterable, so the whitelist never matched). Fixed: any non-blocked error or warning gives NEEDS_REVIEW. Re-run now gives NEEDS_REVIEW. One call took 161 s (latency risk, see task 4).
  - `04_scan_noisy.jpg` and `08_exact_duplicate_of_01.pdf`: NOT RUN yet (I run these myself).
- Known gaps: the 31 Vitest tests passed WITH the verdict bug present, so no test covered verdict mapping; `checkLineItemMath` may not subtract discounts; `lib/llmProvider.ts` may have the wrong Gemini call shape; the `test-invoices/expected/` folder may be missing.
- `testRealExtraction.ts` is the reference for how to call Gemini correctly: `contents` top-level next to `model` and `config`; file part is `{ inlineData: { mimeType, data: <base64> } }`; `temperature` goes inside `config`; parse the model's JSON ONCE (no double-encoding); retry on `fetch failed|429|500|503|UNAVAILABLE|RESOURCE_EXHAUSTED` with backoff.

---

## 2. TASKS

### TASK 1: Fix the safety net (tests and types)
1. Run `npm test`. Paste raw output. Fix only real failures.
2. Add Vitest tests for `determineVerdict` (import it, do not modify it):
   - `total-math` error gives NEEDS_REVIEW
   - `prompt-injection` error gives NEEDS_REVIEW
   - `duplicate-file` error gives BLOCKED
   - `duplicate-vendor-number` error gives BLOCKED
   - warning only gives NEEDS_REVIEW
   - nothing gives SAFE_TO_APPROVE
   - an error with an UNKNOWN id still gives NEEDS_REVIEW (this is the regression test for the bug)
3. `npx tsc --noEmit` on the whole project. Paste raw output. Make sure `CheckResult` is exported from `lib/checks.ts`.
4. Ensure `test-invoices/expected/*.json` and `manifest.json` exist in the repo. If missing, tell me (I will provide them).

### TASK 2: Make extraction code in the app match the verified script
1. Compare `lib/llmProvider.ts` with `scripts/testRealExtraction.ts` (call shape, base64 inlineData, config placement, retry, single JSON parse, prompt text). Fix only differences that are bugs. Show the diff.
2. The app's extraction prompt must be the SAME as the script's prompt (single source of truth: export the prompt from one module; the script is frozen, so copy its text exactly into the lib and note this in `DECISIONS.md`).
3. `lib/checks.ts`: make `checkLineItemMath` verify `quantity * unitPrice - discount == lineTotal` (lineTotal is the amount before tax, after discount; integer minor units). Add tests including a discount line and a rounding edge (for example 96.50 x 60).
4. Add a per-call **timeout of 150 s (configurable via `EXTRACTION_TIMEOUT_MS`)** and one retry. (Real calls measured 31 s, 41 s, 43 s, 66 s, 125 s and 161 s, so a 45 s timeout would wrongly fail many good extractions.) On final failure return a structured "extraction failed" result which the pipeline turns into BLOCKED with reason "could not extract, review manually". Never crash, never fake a result.
5. Latency: calls take 30 to 160 s. Look up the CURRENT maximum function duration on Vercel Hobby (docs, with Fluid Compute) and tell me the real number with the source. Set `export const maxDuration` on the upload route to the highest allowed value, and make sure the UI handles slow calls ("extracting, this can take a couple of minutes"). If the limit is below the observed worst case, propose a fix (for example submit then poll for status) and ask me before building it. If the Gemini SDK allows lowering "thinking" effort for this model, try it and MEASURE time and accuracy on files 01 and 06 only. Report the numbers. Keep it only if the extraction is still correct.
6. **STOP gate A.** Report and wait.

### TASK 3: Phase 4 API + persistence
1. Upload endpoint `POST /api/invoices`: validate type (pdf/png/jpg only) and size (max 4 MB, because Vercel's request limit is about 4.5 MB); read bytes; SHA-256 hash; extract; Zod validate; run all checks; duplicate lookup; save; write audit log; return result. Error responses must be clear and human-readable.
2. Normalisation (pure functions, unit-tested): vendor = lowercase, trim, collapse spaces, strip punctuation and company suffixes (pvt, ltd, llp, inc, co, limited); invoice number = lowercase, strip every non-alphanumeric character, strip leading zeros of numeric runs only if documented in `DECISIONS.md`.
3. Duplicate logic:
   - same `fileHash` already stored gives error `duplicate-file` (BLOCKED)
   - same normalised vendor + normalised invoice number gives error `duplicate-vendor-number` (BLOCKED)
   - same vendor + same total + same invoice date but a DIFFERENT invoice number gives WARNING `possible-duplicate` (NEEDS_REVIEW, never BLOCKED)
   - same Flipkart-style "order id, different invoice numbers" is NOT a duplicate
   - the invoice being re-checked must never match itself
4. Endpoints: `GET /api/invoices` (list), `GET /api/invoices/[id]`, `PATCH` (reviewer edits: re-run checks server-side with the edited values and store the new verdict), `POST .../approve`, `POST .../reject` (reason required). Approving a BLOCKED invoice must require an explicit override reason and be written to the audit log. Approve/reject only changes status; it never changes the extracted data.
5. Tests: unit tests for normalisation and duplicate logic, plus an integration test against a temp local DB: upload 01 (must NOT be blocked), upload byte-identical copy (must be BLOCKED `duplicate-file`). Use a stubbed extractor ONLY inside automated tests, and label them as such.
6. Real end-to-end (needs my API key, I run it): provide the exact commands for me. Report `NOT RUN` for anything needing the real API.
7. **STOP gate B.**

### TASK 4: Phase 5 UI
- Upload (drag and drop, progress/"extracting, this can take up to a minute" state, error states).
- Review screen: file preview on the left, extracted fields on the right, a big verdict banner (colour AND text AND icon, not colour alone), the list of reasons in plain English ("Printed total is 76,756.00 but subtotal + tax = 75,756.00"), low-confidence fields highlighted, inline editing that re-runs checks live, Approve / Reject buttons (Approve de-emphasised when BLOCKED).
- List page with filter by verdict/status and an audit trail view.
- Accessibility: keyboard navigable, labels, contrast, `aria-live` for verdict changes.
- Mobile-reasonable layout. No fake data anywhere in the UI.
- **STOP gate C.** Give me the exact steps to click through it.

### TASK 5: Phase 6 verification (honest)
- `VERIFICATION_LOG.md`: one table row per real run: file, what I expected, raw tool result, correct/wrong, how it was checked, fix (if any). Include the determineVerdict bug found via test 06 as a real finding. Rows for 04 and 08 stay `NOT RUN YET` until I paste real output. Wrong results stay in the log: do not hide failures.
- Optionally a script `scripts/runAll.ts` that runs all files through the real pipeline and writes the raw outputs to `verification-runs/` (gitignored if large). It must refuse to run without a key. It must never write placeholder results.

### TASK 6: Phase 7 docs
- `README.md` with EXACTLY these sections: The problem in my words / Questions I asked and questions I'd still ask / Assumptions I made / What I built and how to run it / How I checked it works / How I used AI tools / What I'd do next / Demo link.
- `QUESTIONS_AND_ASSUMPTIONS.md` (state that INR/GST invoices were also tested, beyond the assumed UK/GBP).
- "How I used AI tools" must be honest: Gemini is the extractor; Claude and OpenCode helped build; list what the AI got wrong (fabricated test results by a coding agent, the `new Set` bug, wrong Gemini call shape) and how I caught it.
- Draft only. I will edit it into my own words.

### TASK 7: Phase 8 deploy
- Vercel + Turso setup steps for me (env vars: `GEMINI_API_KEY`, `LLM_MODEL`, `LLM_PROVIDER`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`). Migrations against Turso.
- Smoke test the live URL with files 01, 06 and the duplicate of 01; tell me what to expect, and I will paste real results.
- Pre-submit checklist: no secrets in git history (`git log -p | findstr /i "AIza"`), links work in an incognito window, README renders, repo is public or shared as required, demo script (what to show, in order, 3 to 5 minutes, no personal data on screen).

---

## 3. REPORT FORMAT (every time)

```
TASK n: <name>
Command: <exact command>
Output:  <raw, unedited>
Result:  PASS / FAIL / NOT RUN (reason)
Files changed: <list>
Risks: <what could still be wrong>
One thing Pardu should be able to explain in the review: <one sentence>
```

Start with TASK 1 now. Do not begin TASK 2 until I type "continue".
