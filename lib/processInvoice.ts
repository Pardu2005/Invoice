// Import required modules and types
import crypto from "crypto";
import { and, eq, gte, lte, ne } from "drizzle-orm";
import { db } from "./db";
import { invoices, auditLog } from "./schema";
import { extractionSchema, normalizeVendor, normalizeInvoiceNumber, type DuplicateCheckContext } from "./checks";
import { determineVerdict } from "./determineVerdict";
import { runAllChecks, duplicateTypeFromChecks } from "./runChecks";
import { type ExtractionProvider } from "./llmProvider";

// ============================================================
// SHA-256 file hash
// ============================================================
export function fileHash(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

// ============================================================
// DuplicateCheckContext implementation using drizzle
// ============================================================
export function buildDuplicateCheckContext(
  database?: any,
  excludeId?: string
): DuplicateCheckContext {
  const queryDb = database ?? db;

  const selectRow = {
    id: invoices.id,
    fileHash: invoices.fileHash,
    vendorNameNormalized: invoices.vendorNameNormalized,
    invoiceNumberNormalized: invoices.invoiceNumberNormalized,
    invoiceDate: invoices.invoiceDate,
    totalAmount: invoices.totalAmount,
    currency: invoices.currency,
    verdict: invoices.verdict,
    extractionJson: invoices.extractionJson,
  };

  return {
    lookupByFileHash: async (hash: string) => {
      // An extraction_failed row is not a real previous invoice; do not let a
      // failed attempt block a later retry of the same file as a duplicate.
      const conditions = [
        eq(invoices.fileHash, hash),
        ne(invoices.status, "extraction_failed"),
        ne(invoices.status, "blocked"),
      ];
      if (excludeId) conditions.push(ne(invoices.id, excludeId));
      const rows = await queryDb
        .select(selectRow)
        .from(invoices)
        .where(and(...conditions));

      if (rows.length === 0) return { exists: false, previousInvoice: null };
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
            eq(invoices.invoiceNumberNormalized, invoiceNumberNormalized),
            ne(invoices.status, "extraction_failed"),
            ne(invoices.status, "blocked"),
            ...(excludeId ? [ne(invoices.id, excludeId)] : [])
          )
        );

      if (rows.length === 0) return { exists: false, previousInvoice: null };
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
            lte(invoices.invoiceDate, toStr),
            ne(invoices.status, "extraction_failed"),
            ne(invoices.status, "blocked"),
            ...(excludeId ? [ne(invoices.id, excludeId)] : [])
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
// Persist an extraction-failed row and return the structured result
// ============================================================
async function saveExtractionFailure(
  database: any,
  hash: string,
  fileName: string,
  mimeType: string,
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
    mimeType,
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
    duplicateType: undefined as string | undefined,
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

  // b2) Exact same file already uploaded -> BLOCKED without calling the LLM.
  // Identical bytes cannot yield a different invoice, so reuse the earlier
  // extraction for display and record a new blocked row + audit entry.
  const fileDup = await context.lookupByFileHash(hash);
  if (fileDup?.exists && fileDup.previousInvoice) {
    const prev = fileDup.previousInvoice;
    const rowId = crypto.randomUUID();
    const dupChecks = [
      {
        id: "duplicate-file",
        severity: "error" as const,
        message: "This exact file was already uploaded",
        fieldsInvolved: ["fileHash"],
      },
    ];
    await database.insert(invoices).values({
      id: rowId,
      fileName: input.fileName,
      mimeType: input.mimeType,
      fileData: input.bytes.toString("base64"),
      fileHash: hash,
      vendorNameNormalized: prev.vendorNameNormalized ?? "",
      invoiceNumberNormalized: prev.invoiceNumberNormalized ?? "",
      invoiceDate: prev.invoiceDate ?? "",
      totalAmount: prev.totalAmount ?? 0,
      currency: prev.currency ?? "",
      extractionJson: prev.extractionJson ?? null,
      verdict: "BLOCKED",
      verdictReasonsJson: JSON.stringify(dupChecks),
      status: "blocked",
    });
    await database.insert(auditLog).values({
      invoiceId: rowId,
      action: "uploaded",
      detailsJson: JSON.stringify({
        fileHash: hash,
        fileName: input.fileName,
        verdict: "BLOCKED",
        duplicateType: "fileHash",
        duplicateOf: prev.id,
      }),
    });
    return {
      id: rowId,
      fileHash: hash,
      vendorNameNormalized: prev.vendorNameNormalized ?? "",
      invoiceNumberNormalized: prev.invoiceNumberNormalized ?? "",
      totalAmount: prev.totalAmount ?? 0,
      invoiceDate: prev.invoiceDate ?? "",
      verdict: "BLOCKED" as const,
      status: "blocked" as const,
      duplicateType: "fileHash" as string | undefined,
    };
  }

  // c) Provider: use injected provider or create the Gemini provider
  const provider =
    deps?.provider ?? (await import("./llmProvider")).createGeminiProvider();

  // d) Extract (never crash: a failure becomes a structured extraction_failed result)
  let extractionResult: any;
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
      input.mimeType,
      `Could not extract, review manually: ${message}`
    );
  }

  // e) Validate with Zod (from lib/checks.ts)
  const parsed = extractionSchema.safeParse(extractionResult);
  if (!parsed.success) {
    const message =
      "Extraction failed validation: " +
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    return saveExtractionFailure(database, hash, input.fileName, input.mimeType, message);
  }

  const data = parsed.data;
  const rawText = typeof extractionResult?.rawText === "string" ? extractionResult.rawText : "";

  // f) Run ALL deterministic checks + duplicate checks
  const checks = await runAllChecks(data, hash, context, rawText);

  // g) Determine verdict via the single source of truth
  const { verdict } = determineVerdict(checks);

  const duplicateType = duplicateTypeFromChecks(checks);
  const status = verdict === "BLOCKED" ? "blocked" : "pending";
  const rowId = crypto.randomUUID();
  const minorTotal = Math.round((data.totalAmount ?? 0) * 100);
  const vendorNormalized = normalizeVendor(data.vendorName);
  const invoiceNumberNormalized = normalizeInvoiceNumber(data.invoiceNumber);

  // h) Persist the invoice row (including the file for review-screen preview)
  await database.insert(invoices).values({
    id: rowId,
    fileName: input.fileName,
    mimeType: input.mimeType,
    fileData: input.bytes.toString("base64"),
    fileHash: hash,
    vendorNameNormalized: vendorNormalized,
    invoiceNumberNormalized: invoiceNumberNormalized,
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
    vendorNameNormalized: vendorNormalized,
    invoiceNumberNormalized: invoiceNumberNormalized,
    totalAmount: minorTotal,
    invoiceDate: data.invoiceDate ?? "",
    verdict,
    status,
    duplicateType,
  };
}
