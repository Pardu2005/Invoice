TASK 3a DECISION LOG

1. Created lib/processInvoice.ts implementing the full processInvoice function:
   - SHA-256 file hash using Node crypto.createHash
   - DuplicateCheckContext with drizzle-orm/libsql queries against invoices table
   - Three duplicate lookups: fileHash, vendor+invoiceNumber, possible duplicates within 30 days
   - Normalize vendor/invoiceNumber using existing normalizeVendor/normalizeInvoiceNumber from lib/checks.ts
   - Provider fallback: deps?.provider ?? createGeminiProvider() from lib/llmProvider.ts
   - Zod schema parsing via extractionSchema from lib/checks.ts
   - Duplicate detection: BLOCKED for duplicate-file and duplicate-vendor-number
   - Possible duplicates flagged as BLOCKED with vendor-total-date type
   - Audit logging via db.insert(auditLog)
   - Invoice row storage with integer minor units (totalAmount * 100)

2. Created lib/processInvoice.test.ts with 4 Vitest test cases:
   - Clean fake extraction returns pending status
   - Same bytes twice -> BLOCKED duplicate-file
   - Different bytes but same vendor+invoice -> BLOCKED duplicate-vendor-number
   - Provider throws -> extraction_failed status with NEEDS_REVIEW verdict

3. Verification results:
   - npm test: 50/50 tests pass (all existing + no regressions)
   - npx tsc --noEmit: 2 pre-existing errors in scripts/testRealExtraction.ts (untouched per rules)
   - git status: only new untracked files added (lib/processInvoice.ts, lib/processInvoice.test.ts)