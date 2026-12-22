# Questions & Assumptions

## Questions I asked (and the assumptions I made)

| # | Question | Why it matters | Assumption made |
| --- | --- | --- | --- |
| 1 | Expected weekly invoice volume? | Batch processing, rate limits, caching | Low volume (tens–hundreds/week); single-user upload is fine |
| 2 | Typical file formats and scan quality? | Extraction reliability, pre-processing | Mostly digital PDFs and occasional JPG/PNG scans |
| 3 | What counts as a duplicate? | Core rule; false blocks vs missed double payment | Same file hash → BLOCKED; same normalised vendor + invoice number → BLOCKED; same vendor + total + date within 30 days with a **different** invoice number → warning (`possible-duplicate`) → NEEDS_REVIEW |
| 4 | Are PO numbers required? | Data model and form fields | Optional; extracted if present, not checked |
| 5 | Rounding tolerance for maths? | Quantity × unit price, subtotal + tax = total | 1 minor unit, comparing integer minor units |
| 6 | Tax models in scope (VAT, GST, inclusive/exclusive)? | Total check logic | Taxable value + tax = total, as printed; discount applied before tax; mixed rates per line allowed |
| 7 | Who can approve, and can a BLOCKED invoice ever be approved? | Workflow and audit | Single clerk role; Approve/Reject always explicit; approving BLOCKED requires a typed override reason logged in the audit trail |
| 8 | Currencies and tax formats? | Validation | ISO 4217 currency code, any currency; real test invoices are INR/GST (see note below); GBP exercised in stub tests |
| 9 | Can invoice contents be sent to a third-party LLM? | Legal/compliance | Synthetic invoices only for this demo; Gemini free tier may use inputs to improve Google products — production needs a paid tier / DP review |
| 10 | Audit requirements? | Schema and compliance | Log upload, extraction failure, edit, approve, reject with timestamp and details; retention not enforced |
| 11 | Cost of a false "safe" vs a false "needs review"? | Bias of the verdict | False "safe" is much worse; fail toward human review |
| 12 | Accessibility requirements? | UI design | WCAG-AA-minded: labels, keyboard operation, colour plus text plus icon, `aria-live` for status, visible focus rings |
| 13 | Expected lifespan / maintenance? | Stack choices | Take-home demo; favour clear, maintainable code over cleverness |
| 14 | Integration with a finance/payment system? | Output format | Out of scope; approved status is stored in the tool |
| 15 | Search/filter needs? | List page design | Filter by verdict and status; no free-text search yet |
| 16 | What should happen if extraction fails or the file is unreadable? | Failure handling | Save an `extraction_failed` row with verdict NEEDS_REVIEW so the clerk sees it; never drop it silently |
| 17 | Should ambiguous printed dates be guessed? | Date correctness | The prompt asks for the best reading in ISO format and to note ambiguity in `documentNotes`; date checks flag invalid/future/old dates for review |

### Note on INR/GST vs GBP

Every real test invoice in `test-invoices/` is an **Indian GST invoice in INR** (CGST/SGST, mixed
12% and 18% lines). That is what the real Gemini runs exercised. The code makes no currency
assumption (ISO 4217 validation, currency stored per invoice), and a **GBP** case is covered in the
automated tests with a stub provider only. A real GBP/UK VAT invoice has **not** been run through
the model yet; the council assumption of "UK/GBP" from the brief is therefore broader than what
was actually tested. The tool treats `currency` as data and formats totals using the stored
currency code.

## Questions I'd still ask the council

- What is the real weekly volume, and does intake come by email or a shared drive rather than
  manual upload?
- Which finance system receives approved invoices, and in what export format?
- What retention period and deletion rules apply to stored files and the audit log?
- Are there vendor-master or PO-matching rules that should be part of the checks?
- Should a `possible-duplicate` hard-block payment or only warn? (Currently warns → NEEDS_REVIEW.)
- What auth/SSO, roles and segregation-of-duties are required for production?
- Should "ACME Ltd" and "ACME Limited" be treated as the same vendor? (Currently not — exact
  normalised match only.)

## Assumptions made

### Product / domain

1. **Synthetic data only** — all test invoices are fictional; no real supplier or personal data in
   the repo.
2. **Human always decides** — the tool recommends; a clerk clicks Approve or Reject. No
   auto-approval even for SAFE_TO_APPROVE.
3. **Verdict is deterministic** — BLOCKED (hard duplicates only) > NEEDS_REVIEW (any other error or
   warning) > SAFE_TO_APPROVE (no errors/warnings, critical confidence ≥ 0.85).
4. **Prompt-injection text in a document is data** — it raises a `prompt-injection` error →
   NEEDS_REVIEW; the prompt tells the model to ignore instructions inside the document.
5. **Money as integer minor units** — stored and compared as integers, never float equality.
6. **Normalisation is exact, not fuzzy** — vendor lowercase/punctuation-stripped; invoice number
   lowercase with leading zeros stripped and non-alphanumerics removed.
7. **Re-check excludes self** — editing an invoice never flags it as its own duplicate.
8. **Exact-file duplicate short-circuit** — re-uploading byte-identical content is BLOCKED on the
   SHA-256 hash before calling the model, and the new row reuses the earlier extraction for
   display. Different bytes always get a fresh extraction.

### Technical

9. **Gemini model from `LLM_MODEL` only** — the primary model is read strictly from `LLM_MODEL`
   and the provider throws if missing. Optional `LLM_FALLBACK_MODELS` rotates extra models across
   retry attempts on retryable errors (429/500/503); a daily-quota 429 drops that model immediately.
   The live deployment uses `gemini-3.5-flash-lite` with fallbacks
   `gemini-4-helium,gemini-3.1-flash-lite`.
10. **Structured JSON output** — `responseMimeType: "application/json"`, `temperature: 0`, prompt
    copied verbatim from the frozen reference script.
11. **Turso (libSQL) for production, local SQLite in dev** — Vercel has no persistent disk; same
    Drizzle schema and migration for both.
12. **4 MB upload limit** — PDF/PNG/JPG only, enforced in UI and API (Vercel body cap ~4.5 MB).
13. **Next.js 16 App Router** with Cache Components; `maxDuration = 300` on the upload route
    (Vercel Hobby with Fluid Compute allows 300 s).
14. **No auth, no rate limiting, no browser E2E test** — acceptable for a single-user take-home
    demo, documented as gaps.

### Known limits

- Poor scans (blurry, rotated, low contrast) can be misread or flagged low-confidence.
- Duplicate matching is exact after normalisation; no fuzzy vendor matching, no PO matching.
- Real-model testing covers only the synthetic INR/GST set (all four starter invoices were run
  through the real API: 01 SAFE, 04 SAFE after a 503 retry, 06 NEEDS_REVIEW `total-math`, 08
  BLOCKED duplicate). On the noisy scan `04` the model self-reported 0.98–0.99 confidence, so low
  confidence did not fire; all fields were correct, but confidence is not calibrated.
- Uploaded file bytes are stored base64 in the database for preview.
- Free-tier Gemini inputs may be used to improve Google products.
