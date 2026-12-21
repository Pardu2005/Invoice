// Import required modules and types
import crypto from "crypto";
import { drizzle } from "drizzle-orm/libsql";
import { createClient } from "@libsql/client";
import { and, eq, gte, lte } from "drizzle-orm";
import { z } from "zod";
import { invoices, auditLog } from "./schema";
import {
  extractionSchema,
  type CheckResult,
  type DuplicateCheckContext,
  checkRequiredFieldsPresent,
  checkLineItemMath,
  checkSubtotal,
  checkTotalMath,
  checkDateSanity,
  checkCurrencySanity,
  checkLowConfidenceFields,
  checkLowAmount,
  checkPromptInjection,
  checkUnusualAmounts,
  checkExactFileDuplicate,
  checkSameVendorInvoiceNumber,
  checkPossibleDuplicates,
  normalizeVendor,
  normalizeInvoiceNumber,
} from "./checks";
import { determineVerdict } from "./determineVerdict";
import { type ExtractionProvider } from "./llmProvider";

type Extraction = z.infer<typeof extractionSchema>;

// Database URL: use TURSO_DATABASE_URL env var, or local SQLite file in dev
const databaseUrl = process.env.TURSO_DATABASE_URL || "file:local.db";

// Create libSQL client and drizzle instance
const libsqlClient = createClient({ url: databaseUrl });
const db = drizzle(libsqlClient);

// ============================================================
// SHA-256 file hash
// ============================================================
function fileHash(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

// ============================================================
// DuplicateCheckContext implementation using drizzle
// ============================================================
function buildDuplicateCheckContext(database?: any): DuplicateCheckContext {
  const queryDb = database ?? db;

  const selectRow = {
    fileHash: invoices.fileHash,
    vendorNameNormalized: invoices.vendorNameNormalized,
    invoiceNumberNormalized: invoices.invoiceNumberNormalized,
    invoiceDate: invoices.invoiceDate,
    totalAmount: invoices.totalAmount,
    currency: invoices.currency,
    verdict: invoices.verdict,
  };

  return {
    lookupByFileHash: async (hash: string) => {
      const rows = await queryDb
        .select(selectRow)
        .from(invoices)
        .where(eq(invoices.fileHash, hash));

      if (rows.length === 0) {
        return { exists: false, previousInvoice: null };
      }
      return { exists: true, previousInvoice: rows[0] };
    },

    lookupByVendorAndNumber: async (
      vendorNormalized: string,
      invoiceNumberNormalized: string
    ) => {
      const rows = await queryDb
        .select(selectRow)
        .from(invoices)
        .where(
          and(
            eq(invoices.vendorNameNormalized, vendorNormalized),
            eq(invoices.invoiceNumberNormalized, invoiceNumberNormalized)
          )
        );

      if (rows.length === 0) {
        return { exists: false, previousInvoice: null };
      }
      return { exists: true, previousInvoice: rows[0] };
    },

    lookupPossibleDuplicates: async (
      vendorNormalized: string,
      totalAmount: number,
      invoiceDate: Date,
      daysWindow: number
    ) => {
      // DB stores total in minor units; the check passes major units.
      const totalMinor = Math.round(totalAmount * 100);
      const from = new Date(invoiceDate);
      from.setDate(from.getDate() - daysWindow);
      const fromStr = from.toISOString().slice(0, 10);
      const toStr = invoiceDate.toISOString().slice(0, 10);

      const rows = await queryDb
        .select(selectRow)
        .from(invoices)
        .where(
          and(
            eq(invoices.vendorNameNormalized, vendorNormalized),
            eq(invoices.totalAmount, totalMinor),
            gte(invoices.invoiceDate, fromStr),
            lte(invoices.invoiceDate, toStr)
          )
        );

      return rows.map((row: any) => ({
        invoice: row,
        matchType: "exact-vendor-total-date" as const,
      }));
    },
  };
}

// ============================================================
// Determine duplicate type from collected checks (for reporting)
// ============================================================
function duplicateTypeFromChecks(checks: CheckResult[]): string | undefined {
  if (checks.some((c) => c.id === "duplicate-file")) return "fileHash";
  if (checks.some((c) => c.id === "duplicate-vendor-number")) return "vendorNumber";
  if (checks.some((c) => c.id === "possible-duplicate")) return "vendor-total-date";
  return undefined;
}

// ============================================================
// Persist an extraction-failed row and return the structured result
// ============================================================
async function saveExtractionFailure(
  database: any,
  hash: string,
  fileName: string,
  message: string
) {
  const rowId = crypto.randomUUID();

  await database.insert(auditLog).values({
    invoiceId: rowId,
    action: "extraction_failed",
    detailsJson: JSON.stringify({ error: message }),
  });

  await database.insert(invoices).values({
    id: rowId,
    fileName,
    fileHash: hash,
    vendorNameNormalized: "",
    invoiceNumberNormalized: "",
    invoiceDate: "",
    totalAmount: 0,
    currency: "",
    extractionJson: JSON.stringify({ error: message }),
    verdict: "NEEDS_REVIEW",
    verdictReasonsJson: JSON.stringify([
      { id: "extraction_failed", severity: "error", message },
    ]),
    status: "extraction_failed",
  });

  return {
    id: rowId,
    fileHash: hash,
    vendorNameNormalized: "",
    invoiceNumberNormalized: "",
    totalAmount: 0,
    invoiceDate: "",
    verdict: "NEEDS_REVIEW" as const,
    status: "extraction_failed" as const,
    duplicateType: undefined,
  };
}

// ============================================================
// Process invoice function
// ============================================================
export async function processInvoice(
  input: {
    bytes: Buffer;
    mimeType: string;
    fileName: string;
  },
  deps?: {
    provider?: ExtractionProvider;
    db?: any;
  }
) {
  // a) fileHash = SHA-256 hex of bytes
  const hash = fileHash(input.bytes);

  // b) Resolve database and duplicate-check context
  const database = deps?.db ?? db;
  const context = buildDuplicateCheckContext(database);

  // c) Provider: use injected provider or create the Gemini provider
  const provider =
    deps?.provider ?? (await import("./llmProvider")).createGeminiProvider();

  // d) Extract (never crash: a failure becomes a structured extraction_failed result)
  let extractionResult: unknown;
  try {
    extractionResult = await provider.extract({
      bytes: input.bytes,
      mimeType: input.mimeType,
      fileName: input.fileName,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return saveExtractionFailure(
      database,
      hash,
      input.fileName,
      `Could not extract, review manually: ${message}`
    );
  }

  // e) Validate with Zod (from lib/checks.ts)
  const parsed = extractionSchema.safeParse(extractionResult);
  if (!parsed.success) {
    const message =
      "Extraction failed validation: " +
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return saveExtractionFailure(database, hash, input.fileName, message);
  }

  const data: Extraction = parsed.data;

  // f) Run ALL deterministic checks + duplicate checks
  const checks: CheckResult[] = [];

  checks.push(...(await checkExactFileDuplicate(hash, context)));
  checks.push(...(await checkSameVendorInvoiceNumber(data, context)));
  checks.push(...(await checkPossibleDuplicates(data, context)));
  checks.push(...checkRequiredFieldsPresent(data));
  checks.push(...checkLineItemMath(data));
  checks.push(...checkSubtotal(data));
  checks.push(...checkTotalMath(data));
  checks.push(...checkDateSanity(data));
  checks.push(...checkCurrencySanity(data));
  checks.push(...checkLowConfidenceFields(data));
  checks.push(...checkLowAmount(data));
  checks.push(...checkPromptInjection(data, ""));
  checks.push(...checkUnusualAmounts(data));

  // g) Determine verdict via the single source of truth
  const { verdict } = determineVerdict(checks);

  const duplicateType = duplicateTypeFromChecks(checks);
  const status = verdict === "BLOCKED" ? "blocked" : "pending";
  const rowId = crypto.randomUUID();
  const minorTotal = Math.round((data.totalAmount ?? 0) * 100);

  // h) Persist the invoice row
  await database.insert(invoices).values({
    id: rowId,
    fileName: input.fileName,
    fileHash: hash,
    vendorNameNormalized: normalizeVendor(data.vendorName),
    invoiceNumberNormalized: normalizeInvoiceNumber(data.invoiceNumber),
    invoiceDate: data.invoiceDate ?? "",
    totalAmount: minorTotal,
    currency: data.currency ?? "",
    extractionJson: JSON.stringify(extractionResult),
    verdict,
    verdictReasonsJson: JSON.stringify(checks),
    status,
  });

  // i) Audit log
  await database.insert(auditLog).values({
    invoiceId: rowId,
    action: "uploaded",
    detailsJson: JSON.stringify({
      fileHash: hash,
      fileName: input.fileName,
      vendorName: data.vendorName,
      invoiceNumber: data.invoiceNumber,
      totalAmount: data.totalAmount,
      verdict,
      duplicateType,
    }),
  });

  return {
    id: rowId,
    fileHash: hash,
    vendorNameNormalized: normalizeVendor(data.vendorName),
    invoiceNumberNormalized: normalizeInvoiceNumber(data.invoiceNumber),
    totalAmount: minorTotal,
    invoiceDate: data.invoiceDate ?? "",
    verdict,
    status,
    duplicateType,
  };
}
