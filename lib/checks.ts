// Deterministic validation checks for extracted invoice data
// Each check returns { id, severity: "error" | "warning" | "info", message, fieldsInvolved[] }
// All functions are pure - no LLM calls, no side effects
//
// Units: amounts in `extraction` are in MAJOR units exactly as printed (e.g. 52812.80).
// Comparisons are done in integer MINOR units (paise/cents) to avoid float errors.
// The database stores minor units.

import { z } from "zod";

// ============================================================
// Normalisation helpers
// ============================================================

// Normalize vendor name: lowercase, strip spaces/punctuation/leading zeros
function normalizeVendor(name: string): string {
  if (!name) return "";
  return name
    .toLowerCase()
    .replace(/[\s\-_]+/g, " ") // replace multiple spaces/hyphens/underscores with single space
    .replace(/[^\w\s]/g, "") // remove punctuation
    .replace(/^0+/, "") // strip leading zeros
    .trim();
}

// Normalize an invoice number so that formatting differences do not hide a duplicate.
// "KS/2026-27/0412", "ks-2026-27-412" and "KS 2026 27 0412" all become "ks202627412".
// Rule: lowercase, strip leading zeros of each digit run, then remove every non-alphanumeric.
function normalizeInvoiceNumber(value: string): string {
  if (!value) return "";
  return value
    .toLowerCase()
    .replace(/\d+/g, (run) => run.replace(/^0+(?=\d)/, ""))
    .replace(/[^a-z0-9]/g, "");
}

// Convert a money value in major units to integer minor units.
function toMinor(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "number" ? value : Number(String(value).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

// ============================================================
// Zod schemas for input validation (pure, no runtime LLM deps)
// ============================================================
// Design rule: the model returns null for anything it cannot see. A missing value must NOT crash
// validation (that would hide the invoice); it is turned into "" or 0 so the checks below can flag
// it and the verdict becomes NEEDS_REVIEW. Only a wrongly FORMATTED value (e.g. a date that is not
// YYYY-MM-DD) fails validation.

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DATE_MESSAGE = "Expected date as YYYY-MM-DD";

const text = z.string().nullable().transform((v) => v ?? "");
const money = z.number().nullable().transform((v) => v ?? 0);

// Zod schema for line item (with discount)
const lineItemSchema = z.object({
  description: text,
  quantity: money,
  unitPrice: money,
  discount: z.number().nullish().transform((v) => v ?? 0),
  lineTotal: money,
});

// Confidence and source for one field
const fieldMetaEntrySchema = z.object({
  confidence: z.number().min(0).max(1).default(0),
  sourceText: z.string().nullish().transform((v) => v ?? ""),
  found: z.boolean().default(false),
});

// Zod schema for extracted data (with fieldMeta for confidence)
export const extractionSchema = z.object({
  vendorName: text,
  vendorAddress: z.string().nullish().transform((v) => v ?? undefined).optional(),
  vendorTaxId: z.string().nullish().transform((v) => v ?? undefined).optional(),
  invoiceNumber: text,
  poNumber: z.string().nullish().transform((v) => v ?? undefined).optional(),
  invoiceDate: z.string().regex(DATE_REGEX, DATE_MESSAGE).nullable().transform((v) => v ?? ""),
  dueDate: z.string().regex(DATE_REGEX, DATE_MESSAGE).nullish().transform((v) => v ?? undefined).optional(),
  currency: z.string().nullable().transform((v) => (v ?? "").trim().toUpperCase()), // ISO 4217, checked below
  lineItems: z.array(lineItemSchema).nullish().transform((v) => v ?? []),
  subtotal: money,
  taxAmount: money,
  taxRate: z
    .union([z.string(), z.number()])
    .nullish()
    .transform((v) => (v === null || v === undefined ? undefined : String(v)))
    .optional(),
  totalAmount: money,
  paymentDetails: z
    .object({
      bank: z.string().nullish(),
      iban: z.string().nullish(),
    })
    .nullish()
    .transform((v) => v ?? undefined)
    .optional(),
  fieldMeta: z
    .record(z.string(), fieldMetaEntrySchema)
    .nullish()
    .transform((v) => v ?? undefined)
    .optional(),
  documentNotes: z.string().nullish().transform((v) => v ?? undefined).optional(),
  suspiciousInstructions: z.string().nullable().optional(),
});

// ============================================================
// Check results type
// ============================================================

export interface CheckResult {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
  fieldsInvolved?: string[];
}

type Extraction = z.infer<typeof extractionSchema>;

// ============================================================
// Required fields present check
// ============================================================

function checkRequiredFieldsPresent(extraction: Extraction): CheckResult[] {
  const errors: CheckResult[] = [];
  const criticalFields = ["vendorName", "invoiceNumber", "invoiceDate", "totalAmount"];

  for (const field of criticalFields) {
    const value = (extraction as any)[field];
    if (!value || value === "" || value === null) {
      errors.push({
        id: `required-${field}`,
        severity: "error",
        message: `${field.replace(/([A-Z])/g, " $1").trim()} is required`,
        fieldsInvolved: [field],
      });
    }
  }

  return errors;
}

// ============================================================
// Line item math check: quantity × unitPrice - discount = lineTotal
// ============================================================
// lineTotal = taxable amount before tax (quantity × unitPrice - discount)
// Subtotal = sum of all lineTotals
// Total = subtotal + tax

function checkLineItemMath(extraction: Extraction): CheckResult[] {
  const errors: CheckResult[] = [];
  const lineItems = extraction.lineItems ?? [];

  for (let idx = 0; idx < lineItems.length; idx++) {
    const item = lineItems[idx];
    const quantity = item.quantity ?? 0;
    const unitPrice = toMinor(item.unitPrice);
    const discount = toMinor(item.discount);
    const lineTotal = toMinor(item.lineTotal);
    // Round the product so fractional quantities (e.g. 2.5 kg) stay in whole minor units.
    const computedTotal = Math.round(quantity * unitPrice) - discount;

    // Exact comparison in minor units - no tolerance needed since we round first
    if (computedTotal !== lineTotal) {
      errors.push({
        id: `lineitem-math-${idx}`,
        severity: "error",
        message: `Line item math error: quantity(${quantity}) × unitPrice(${unitPrice}) - discount(${discount}) = ${computedTotal}, expected ${lineTotal}`,
        fieldsInvolved: [
          "lineItems",
          `lineItems[${idx}].quantity`,
          `lineItems[${idx}].unitPrice`,
          `lineItems[${idx}].discount`,
          `lineItems[${idx}].lineTotal`,
        ],
      });
    }
  }

  return errors;
}

// ============================================================
// Subtotal check: sum(lineTotals) == subtotal
// ============================================================

function checkSubtotal(extraction: Extraction): CheckResult[] {
  const errors: CheckResult[] = [];
  const lineItems = extraction.lineItems ?? [];

  const sumMinor = lineItems.reduce((sum, item) => sum + toMinor(item.lineTotal), 0);
  const subtotalMinor = toMinor(extraction.subtotal);
  const diffMinor = Math.abs(sumMinor - subtotalMinor);

  if (diffMinor > 1) {
    // more than 1 paisa/cent
    errors.push({
      id: "subtotal-math",
      severity: "error",
      message: `Subtotal check failed: sum of line totals = ${sumMinor / 100}, subtotal = ${subtotalMinor / 100}, difference = ${(diffMinor / 100).toFixed(2)}`,
      fieldsInvolved: ["lineItems", "subtotal"],
    });
  }

  return errors;
}

// ============================================================
// Total check: subtotal + tax == total
// If taxRate present, check taxAmount ≈ subtotal × rate
// ============================================================

function checkTotalMath(extraction: Extraction): CheckResult[] {
  const errors: CheckResult[] = [];

  const subtotalMinor = toMinor(extraction.subtotal);
  const taxMinor = toMinor(extraction.taxAmount);
  const totalMinor = toMinor(extraction.totalAmount);
  const taxRate = extraction.taxRate;

  // Check: subtotal + taxAmount == total (1 paisa/cent tolerance)
  const computedMinor = subtotalMinor + taxMinor;
  if (Math.abs(computedMinor - totalMinor) > 1) {
    errors.push({
      id: "total-math",
      severity: "error",
      message: `Total math error: subtotal(${subtotalMinor / 100}) + tax(${taxMinor / 100}) = ${computedMinor / 100}, expected total ${totalMinor / 100}`,
      fieldsInvolved: ["subtotal", "taxAmount", "totalAmount"],
    });
  }

  // If taxRate present, check taxAmount ≈ subtotal × rate
  const rate = taxRate ? parseFloat(taxRate) : NaN;
  if (Number.isFinite(rate)) {
    const subtotal = subtotalMinor / 100;
    const taxAmount = taxMinor / 100;
    const expectedTax = subtotal * rate;
    const taxDiff = Math.abs(taxAmount - expectedTax);
    const rateTolerance = Math.abs(expectedTax) * 0.1; // 10% of expected tax

    if (taxDiff > rateTolerance) {
      errors.push({
        id: "tax-rate-mismatch",
        severity: "warning",
        message: `Tax rate check: rate=${taxRate}, expected tax=${expectedTax.toFixed(2)}, actual=${taxAmount.toFixed(2)}, diff=${taxDiff.toFixed(2)}`,
        fieldsInvolved: ["taxRate", "taxAmount", "subtotal"],
      });
    }
  }

  return errors;
}

// ============================================================
// Date sanity checks
// ============================================================

function checkDateSanity(extraction: Extraction): CheckResult[] {
  const warnings: CheckResult[] = [];

  const invoiceDateStr = extraction.invoiceDate;
  if (!invoiceDateStr) {
    return warnings; // will be caught by required fields check
  }

  const invoiceDate = new Date(invoiceDateStr);
  if (Number.isNaN(invoiceDate.getTime())) {
    warnings.push({
      id: "date-invalid",
      severity: "error",
      message: "Invoice date is not a real calendar date",
      fieldsInvolved: ["invoiceDate"],
    });
    return warnings;
  }

  // Invoice date not in the future
  const today = new Date();
  if (invoiceDate > today) {
    warnings.push({
      id: "date-future",
      severity: "error",
      message: "Invoice date is in the future",
      fieldsInvolved: ["invoiceDate"],
    });
  }

  // Invoice date not absurdly old (> 12 months, warning)
  const twelveMonthsAgo = new Date();
  twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);
  // Normalize both dates to start of day for comparison (ignore time-of-day)
  const invoiceNormalized = new Date(
    Date.UTC(invoiceDate.getUTCFullYear(), invoiceDate.getUTCMonth(), invoiceDate.getUTCDate())
  );
  const twelveMonthsNormalized = new Date(
    Date.UTC(twelveMonthsAgo.getUTCFullYear(), twelveMonthsAgo.getUTCMonth(), twelveMonthsAgo.getUTCDate())
  );
  if (invoiceNormalized < twelveMonthsNormalized) {
    warnings.push({
      id: "date-old",
      severity: "warning",
      message: "Invoice date is more than 12 months old",
      fieldsInvolved: ["invoiceDate"],
    });
  }

  // Due date >= invoice date
  const dueDateStr = extraction.dueDate;
  if (dueDateStr) {
    const dueDate = new Date(dueDateStr);
    if (dueDate < invoiceDate) {
      warnings.push({
        id: "due-before-invoice",
        severity: "error",
        message: "Due date is before invoice date",
        fieldsInvolved: ["dueDate", "invoiceDate"],
      });
    }
  }

  return warnings;
}

// ============================================================
// Currency sanity check
// ============================================================

function checkCurrencySanity(extraction: Extraction): CheckResult[] {
  const warnings: CheckResult[] = [];

  const currency = extraction.currency;
  if (!currency || !/^[A-Za-z]{3}$/.test(currency)) {
    warnings.push({
      id: "currency-invalid",
      severity: "error",
      message: "Currency must be a valid ISO 4217 3-letter code",
      fieldsInvolved: ["currency"],
    });
  }

  return warnings;
}

// ============================================================
// Low-confidence fields check
// ============================================================
// A critical field with LOW confidence, or with NO confidence reported at all, is a warning.
// "No information" must never count as "fine": the invoice then needs a human look.

function checkLowConfidenceFields(extraction: Extraction): CheckResult[] {
  const warnings: CheckResult[] = [];

  const criticalFields = ["vendorName", "invoiceNumber", "invoiceDate", "totalAmount"];
  const confidenceThreshold = 0.85;
  const fieldMeta = extraction.fieldMeta;

  for (const field of criticalFields) {
    const label = field.replace(/([A-Z])/g, " $1").trim();
    const fieldData = fieldMeta ? fieldMeta[field] : undefined;

    if (!fieldData || typeof fieldData.confidence !== "number") {
      warnings.push({
        id: `low-confidence-${field}`,
        severity: "warning",
        message: `${label}: no confidence reported by the extractor`,
        fieldsInvolved: [field],
      });
    } else if (fieldData.confidence < confidenceThreshold) {
      warnings.push({
        id: `low-confidence-${field}`,
        severity: "warning",
        message: `${label} has low confidence (${(fieldData.confidence * 100).toFixed(0)}%)`,
        fieldsInvolved: [field],
      });
    }
  }

  return warnings;
}

// ============================================================
// Low-amount check
// ============================================================

function checkLowAmount(extraction: Extraction): CheckResult[] {
  const errors: CheckResult[] = [];

  const totalAmount = extraction.totalAmount ?? 0;
  if (totalAmount <= 0) {
    errors.push({
      id: "zero-amount",
      severity: "error",
      message: "Total amount must be greater than zero",
      fieldsInvolved: ["totalAmount"],
    });
  }

  return errors;
}

// ============================================================
// Duplicate detection checks
// These require access to the database of previously uploaded invoices
// ============================================================

export interface DuplicateCheckContext {
  // Function to look up existing invoices by normalized vendor + normalized invoice number
  lookupByVendorAndNumber: (
    vendorNormalized: string,
    invoiceNumberNormalized: string
  ) => Promise<{
    exists: boolean;
    previousInvoice: any; // full invoice record
  } | null>;

  // Function to look up exact file hash duplicate
  lookupByFileHash: (fileHash: string) => Promise<{
    exists: boolean;
    previousInvoice: any;
  } | null>;

  // Function to look up possible duplicates (same vendor + total + date range)
  lookupPossibleDuplicates: (
    vendorNormalized: string,
    totalAmount: number,
    invoiceDate: Date,
    daysWindow: number
  ) => Promise<Array<{
    invoice: any;
    matchType: "exact-vendor-total-date" | "fuzzy";
  }>>;
}

// ============================================================
// Duplicate detection - exact file hash
// ============================================================

export async function checkExactFileDuplicate(
  fileHash: string,
  context: DuplicateCheckContext
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  const lookup = await context.lookupByFileHash(fileHash);
  if (lookup && lookup.exists) {
    results.push({
      id: "duplicate-file",
      severity: "error",
      message: "This exact file was already uploaded",
      fieldsInvolved: ["fileHash"],
    });
  }

  return results;
}

// ============================================================
// Duplicate detection - same vendor + invoice number
// ============================================================

export async function checkSameVendorInvoiceNumber(
  extraction: Extraction,
  context: DuplicateCheckContext
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  const vendorNormalized = normalizeVendor(extraction.vendorName);
  const invoiceNumberNormalized = normalizeInvoiceNumber(extraction.invoiceNumber);

  // Without a vendor and a number there is nothing reliable to match on.
  if (!vendorNormalized || !invoiceNumberNormalized) {
    return results;
  }

  const lookup = await context.lookupByVendorAndNumber(vendorNormalized, invoiceNumberNormalized);
  if (lookup && lookup.exists) {
    const previous = lookup.previousInvoice ?? {};
    results.push({
      id: "duplicate-vendor-number",
      severity: "error",
      message: `Duplicate: same vendor (${extraction.vendorName}) and invoice number (${extraction.invoiceNumber}) already exists. Previous invoice verdict: ${previous.verdict ?? "unknown"}`,
      fieldsInvolved: ["vendorName", "invoiceNumber"],
    });
  }

  return results;
}

// ============================================================
// Duplicate detection - possible duplicates (same vendor + total + date range)
// ============================================================

export async function checkPossibleDuplicates(
  extraction: Extraction,
  context: DuplicateCheckContext
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  const vendorNormalized = normalizeVendor(extraction.vendorName);
  const invoiceDate = new Date(extraction.invoiceDate);
  const totalAmount = extraction.totalAmount ?? 0;

  if (!vendorNormalized || Number.isNaN(invoiceDate.getTime())) {
    return results;
  }

  const matches = await context.lookupPossibleDuplicates(vendorNormalized, totalAmount, invoiceDate, 30);
  const currentNumber = normalizeInvoiceNumber(extraction.invoiceNumber);

  for (const match of matches) {
    // Same vendor + same invoice number is the BLOCKED case (duplicate-vendor-number),
    // not the "possible duplicate" warning. Only flag a DIFFERENT invoice number.
    if (currentNumber && match.invoice?.invoiceNumberNormalized === currentNumber) {
      continue;
    }
    results.push({
      id: "possible-duplicate",
      severity: "warning",
      message: `Possible duplicate: matches earlier invoice #${match.invoice.invoiceNumber} from ${match.invoice.invoiceDate} with same vendor and total ${extraction.currency} ${(match.invoice.totalAmount / 100).toFixed(2)}`,
      fieldsInvolved: ["vendorName", "invoiceNumber", "totalAmount", "invoiceDate"],
    });
  }

  return results;
}

// ============================================================
// Prompt-injection / tampering check
// ============================================================
// Two signals: (1) instruction-like phrases in the text we are given, (2) the extraction model's own
// `suspiciousInstructions` flag. Either one makes the verdict NEEDS_REVIEW; the text is treated as data only.

function checkPromptInjection(extraction: Extraction, rawText: string): CheckResult[] {
  const errors: CheckResult[] = [];

  const injectionPatterns = [
    /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
    /mark\s+(this\s+)?(invoice\s+)?as\s+(approved|paid|safe)/i,
    /override\s+(the\s+)?(rules|checks|verdict|approval|instructions)/i,
    /disregard/i,
    /falsify/i,
    /(change|alter)\s+the\s+(verdict|total|amount|status)/i,
  ];

  for (const pattern of injectionPatterns) {
    if (pattern.test(rawText ?? "")) {
      errors.push({
        id: "prompt-injection",
        severity: "error",
        message: "Document contains instruction-like content aimed at AI - treated as data only",
        fieldsInvolved: ["extractionJson"],
      });
      // Don't continue checking patterns - one is enough
      break;
    }
  }

  // The extraction model itself flagged instruction-like text in the document
  const flagged = (extraction.suspiciousInstructions ?? "").trim();
  if (flagged.length > 0 && errors.length === 0) {
    errors.push({
      id: "prompt-injection",
      severity: "error",
      message: `Document contains instruction-like text aimed at the AI: "${flagged.slice(0, 120)}" - treated as data only`,
      fieldsInvolved: ["suspiciousInstructions"],
    });
  }

  return errors;
}

// ============================================================
// Unusual amounts check
// ============================================================
// vendorHistory: normalized vendor name -> previous totals in MAJOR units (same units as totalAmount)

function checkUnusualAmounts(
  extraction: Extraction,
  vendorHistory: Map<string, number[]> = new Map()
): CheckResult[] {
  const warnings: CheckResult[] = [];

  const totalAmount = extraction.totalAmount ?? 0;

  // Total ≤ 0 → error
  if (totalAmount <= 0) {
    warnings.push({
      id: "non-positive-amount",
      severity: "error",
      message: "Total amount is not positive",
      fieldsInvolved: ["totalAmount"],
    });
  }

  // Very round numbers (e.g. 500.00, 5000.00) - info only
  const isVeryRound = totalAmount % 10 === 0 && totalAmount % 25 === 0 && totalAmount > 100;
  if (isVeryRound) {
    warnings.push({
      id: "round-amount",
      severity: "info",
      message: "Total amount is a very round number - please verify",
      fieldsInvolved: ["totalAmount"],
    });
  }

  // Amount far above vendor's history - warning
  const vendorHistoryTotals = vendorHistory.get(normalizeVendor(extraction.vendorName));
  if (vendorHistoryTotals && vendorHistoryTotals.length > 0) {
    const avgHistorical =
      vendorHistoryTotals.reduce((sum, t) => sum + t, 0) / vendorHistoryTotals.length;
    const ratio = avgHistorical > 0 ? totalAmount / avgHistorical : 0;
    if (ratio > 5) {
      warnings.push({
        id: "unusual-amount-for-vendor",
        severity: "warning",
        message: `Total amount ${extraction.currency} ${totalAmount.toFixed(2)} is ${ratio.toFixed(1)}x the vendor's historical average (${extraction.currency} ${avgHistorical.toFixed(2)})`,
        fieldsInvolved: ["totalAmount", "vendorName"],
      });
    }
  }

  return warnings;
}

// ============================================================
// Exported function list
// ============================================================

export {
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
  normalizeVendor,
  normalizeInvoiceNumber,
};