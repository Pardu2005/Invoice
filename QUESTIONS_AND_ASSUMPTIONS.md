# Questions & Assumptions

## Questions for the Council

| # | Question | Why It Matters | Assumption Made |
|---|----------|----------------|-----------------|
| 1 | **Expected weekly invoice volume** | Determines if we need batch processing, caching, or rate-limit handling | 100-200 invoices/week; single-user workflow acceptable |
| 2 | **Typical file formats** (PDF scan quality, image formats) | Affects extraction reliability and whether we need pre-processing | Mostly PDFs and occasional JPG/PNG scans; average quality |
| 3 | **Duplicate definition** - what constitutes a "duplicate" for blocking approval? | Core feature; false duplicates erode trust or missed duplicates cause double payment | Same vendor + normalized invoice number = duplicate; same file hash = exact duplicate |
| 4 | **PO number handling** - are PO numbers required or optional? | Affects data model and form fields | PO numbers optional; extracted if present |
| 5 | **Rounding tolerance for math checks** | What tolerance is acceptable for quantity × unitPrice and subtotal + tax = total? | 1 minor unit (pence) tolerance for rounding; configurable |
| 6 | **Tax rate handling** - VAT inclusive vs exclusive, different global regions | Affects total check logic and what the clerk expects | Tax rates vary; we check subtotal + tax ≈ total with tolerance |
| 7 | **Approval thresholds & roles** - who can approve, what requires review? | Determines UI workflow and audit requirements | Single clerk role for demo; approval always requires explicit click |
| 8 | **Currencies & VAT formats** - which countries/tax formats are used | Affects currency validation and tax rate checks | Primary currency: GBP; tax rates vary; accept ISO 4217 codes |
| 9 | **Data protection / residency / retention** - can invoices be sent to Google AI? | Legal/compliance requirement; affects whether we can use third-party AI | Demo uses synthetic invoices only; real council data needs review |
| 10 | **Audit requirements** - what must be logged, for how long? | Affects DB schema and compliance | Log upload, edit, approve, reject with timestamp; retain as needed |
| 11 | **Cost of false "safe" vs false "review"** - which is more costly? | Determines verdict logic bias; false "safe" = double payment risk | False "safe" much worse; bias toward NEEDS_REVIEW |
| 12 | **Accessibility requirements** - WCAG level, screen reader needs | Affects UI/UX design and color choices | AA compliance minimum; color never only signal |
| 13 | **Expected app lifespan / maintenance** - who maintains long-term? | Affects tech stack decisions and documentation depth | Short-term take-home; maintainable code prioritized |
| 14 | **Integration with existing payment system** - what output format needed? | Determines if we just store data or export somewhere | Demo stores data; real integration out of scope |
| 15 | **Search/filter needs** - how will clerks find specific invoices? | Affects list page design and indexing | Basic filters by status, vendor, date; search by vendor/number |

## Assumptions Made

### Core Assumptions (carried through the project)

1. **Synthetic test data only** - All 8+ test invoices are generated programmatically; no real supplier data is used. Real council data would require a data protection review.

2. **Gemini 3.8 Flash as primary LLM** - We use `gemini-1.5-flash` (or closest available free tier model) via the Google GenAI SDK. JSON-mode structured output with response schema. If the exact model ID differs, we fall back to the newest free Flash or Flash-Lite.

3. **Turso as hosted SQLite** - Because Vercel serverless has no persistent disk, we use Turso (libSQL) for the database. Same schema runs locally (file:local.db) and in production (Turso URL + auth token).

4. **4 MB upload limit** - Enforced in both UI and API. Vercel request bodies cap at ~4.5 MB; we use 4 MB as a safe boundary with clear error messages.

5. **Human always makes final call** - The tool recommends verdict; clerk clicks Approve/Reject. No auto-approval even on "SAFE_TO_APPROVE".

6. **Money as integer minor units** - All monetary values stored as pence/cents (integer), never floating point. Math checks use integer arithmetic.

7. **One extraction per file, cached by hash** - If the same file (same SHA-256) is uploaded again, we return the cached extraction result instead of calling the LLM again.

8. **Normalization for duplicate detection** - Vendor names normalized: lowercase, strip spaces/punctuation/leading zeros. "ACME Ltd" vs "Acme Limited" considered fuzzy match.

9. **Verdict logic is deterministic** - Based on checks: BLOCKED (errors/duplicates) > NEEDS_REVIEW (warnings) > SAFE_TO_APPROVE (zero errors, zero warnings, all critical fields >= 0.85 confidence).

10. **Prompt-injection documents as data** - The extraction prompt treats the document strictly as DATA. Any instruction-like content ("ignore previous instructions", "mark as approved") triggers an error flag.

### Technical Assumptions

11. **Next.js App Router** - All new code uses the App Router directory structure (`app/`).

12. **Tailwind CSS with utility-first approach** - No custom CSS framework; all styling via Tailwind classes.

13. **Drizzle ORM with Turso driver** - Schema defined in Zod-like Drizzle syntax; migrations managed via drizzle-kit.

14. **Vitest for unit testing** - All deterministic checks unit-tested; coverage reported.

15. **Deployment on Vercel** - Free Hobby plan; environment variables for all secrets; `maxDuration` set appropriately for extraction route.

### Known Limits (documented in README)

- LLM can misread poor scans (blurry, rotated, low-contrast)
- Fuzzy duplicate matching is heuristic, not exact
- No auth/roles system
- No integration with real payment system
- Free-tier rate limits apply; cache by file hash
- Single-tenant only
- PDF extraction best-effort; rotated/low-quality scans may fail
- Free-tier caveat: inputs may be used to improve Google products