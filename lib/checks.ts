// Deterministic validation checks for extracted invoice data
// Each check returns { id, severity: "error" | "warning" | "info", message, fieldsInvolved[] }
// All functions are pure - no LLM calls, no side effects

import { z } from "zod";

// ============================================================
// Zod schemas for input validation (pure, no runtime LLM deps)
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

// Zod schema for line item (with discount)
const lineItemSchema = z.object({
  description: z.string().nonempty(),
  quantity: z.number().int().positive(),
  unitPrice: z.number().positive(),
  discount: z.number().default(0),
  lineTotal: z.number().positive(),
  _idx: z.number().optional(),
});

// Zod schema for extracted data (with fieldMeta for confidence)
export const extractionSchema = z.object({
  vendorName: z.string().nonempty(),
  vendorAddress: z.string().optional(),
  vendorTaxId: z.string().optional(),
  invoiceNumber: z.string().nonempty(),
  poNumber: z.string().optional(),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected date as YYYY-MM-DD"),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected date as YYYY-MM-DD").optional(),
  currency: z.string().length(3), // ISO 4217
  lineItems: z.array(lineItemSchema),
  subtotal: z.number().positive(),
  taxAmount: z.number().default(0),
  taxRate: z.string().optional(),
  totalAmount: z.number().positive(),
  paymentDetails: z
    .object({
      bank: z.string().optional(),
      iban: z.string().optional(),
    })
    .optional(),
  fieldMeta: z
    .record(z.string(), z.object({
      confidence: z.number().min(0).max(1),
      sourceText: z.string(),
      found: z.boolean(),
    }))
    .optional(),
  documentNotes: z.string().optional(),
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

// ============================================================
// Required fields present check
// ============================================================

function checkRequiredFieldsPresent(
  extraction: z.infer<typeof extractionSchema>
): CheckResult[] {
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

function checkLineItemMath(
  extraction: z.infer<typeof extractionSchema>
): CheckResult[] {
  const errors: CheckResult[] = [];

  const lineItems = extraction.fieldMeta
    ? extraction.lineItems?.map((item, idx) => ({ ...item }))
    : extraction.lineItems;

  if (!lineItems) {
    return errors;
  }

  for (let idx = 0; idx < lineItems.length; idx++) {
    const item = lineItems[idx];
    const quantity = item.quantity ?? 0;
    const unitPrice = item.unitPrice ?? 0;
    const discount = item.discount ?? 0;
    const lineTotal = item.lineTotal ?? 0;
    const computedTotal = quantity * unitPrice - discount;

    // Tolerance: 1 minor unit (pence) for rounding
    const diff = Math.abs(computedTotal - lineTotal);
    const tolerance = 0.01; // 1 pence in major units

    if (diff > tolerance) {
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

function checkSubtotal(
  extraction: z.infer<typeof extractionSchema>
): CheckResult[] {
  const errors: CheckResult[] = [];

  const lineItems = extraction.fieldMeta
    ? extraction.lineItems?.map((item, idx) => ({
        ...item,
        _idx: idx,
      }))
    : extraction.lineItems;

  if (!lineItems) {
    return errors;
  }

  const sumOfLineTotals = lineItems.reduce(
    (sum, item) => sum + (item.lineTotal ?? 0),
    0
  );
  const subtotal = extraction.subtotal ?? 0;
  const diff = Math.abs(sumOfLineTotals - subtotal);
  const tolerance = 0.01; // 1 pence tolerance

  if (diff > tolerance) {
    errors.push({
      id: "subtotal-math",
      severity: "error",
      message: `Subtotal check failed: sum of line totals = ${sumOfLineTotals}, subtotal = ${subtotal}, difference = ${diff.toFixed(2)}`,
      fieldsInvolved: ["lineItems", "subtotal"],
    });
  }

  return errors;
}

// ============================================================
// Total check: subtotal + tax == total
// If taxRate present, check taxAmount ≈ subtotal × rate
// ============================================================

function checkTotalMath(
  extraction: z.infer<typeof extractionSchema>
): CheckResult[] {
  const errors: CheckResult[] = [];

  const subtotal = extraction.subtotal ?? 0;
  const taxAmount = extraction.taxAmount ?? 0;
  const total = extraction.totalAmount ?? 0;
  const taxRate = extraction.taxRate;

  // Check: subtotal + taxAmount ≈ total
  const computedTotal = subtotal + taxAmount;
  const diff = Math.abs(computedTotal - total);
  const tolerance = 0.01; // 1 pence tolerance

  if (diff > tolerance) {
    errors.push({
      id: "total-math",
      severity: "error",
      message: `Total math error: subtotal(${subtotal}) + tax(${taxAmount}) = ${computedTotal}, expected total ${total}`,
      fieldsInvolved: ["subtotal", "taxAmount", "totalAmount"],
    });
  }

  // If taxRate present, check taxAmount ≈ subtotal × rate
  if (taxRate) {
    const expectedTax = subtotal * parseFloat(taxRate);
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

function checkDateSanity(
  extraction: z.infer<typeof extractionSchema>
): CheckResult[] {
  const warnings: CheckResult[] = [];

  const invoiceDateStr = extraction.invoiceDate;
  if (!invoiceDateStr) {
    return warnings; // will be caught by required fields check
  }

  const invoiceDate = new Date(invoiceDateStr);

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
  // Compare full dates: check if invoice date is more than 12 months before today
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

function checkCurrencySanity(
  extraction: z.infer<typeof extractionSchema>
): CheckResult[] {
  const warnings: CheckResult[] = [];

  const currency = extraction.currency;
  if (!currency || currency.length !== 3) {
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

function checkLowConfidenceFields(
  extraction: z.infer<typeof extractionSchema>
): CheckResult[] {
  const warnings: CheckResult[] = [];

  const criticalFields = ["vendorName", "invoiceNumber", "invoiceDate", "totalAmount"];
  const confidenceThreshold = 0.85;

  // Check fieldMeta for critical fields
  const fieldMeta = extraction.fieldMeta;
  if (fieldMeta) {
    for (const field of criticalFields) {
      const fieldData = fieldMeta[field as keyof typeof fieldMeta];
      if (fieldData && typeof fieldData.confidence === "number") {
        if (fieldData.confidence < confidenceThreshold) {
          warnings.push({
            id: `low-confidence-${field}`,
            severity: "warning",
            message: `${field.replace(/([A-Z])/g, " $1").trim()} has low confidence (${(fieldData.confidence * 100).toFixed(0)}%)`,
            fieldsInvolved: [field],
          });
        }
      }
    }
  }

  return warnings;
}

// ============================================================
// Low-amount check
// ============================================================

function checkLowAmount(
  extraction: z.infer<typeof extractionSchema>
): CheckResult[] {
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
  // Function to look up existing invoices by normalized vendor + invoice number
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
  extraction: z.infer<typeof extractionSchema>,
  context: DuplicateCheckContext
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  const vendorNormalized = normalizeVendor(extraction.vendorName);
  const invoiceNumberNormalized = normalizeVendor(extraction.invoiceNumber);

  const lookup = await context.lookupByVendorAndNumber(
    vendorNormalized,
    invoiceNumberNormalized
  );
  if (lookup && lookup.exists) {
    results.push({
      id: "duplicate-vendor-number",
      severity: "error",
      message: `Duplicate: same vendor (${extraction.vendorName}) and invoice number (${extraction.invoiceNumber}) already exists. Previous invoice status: ${lookup.previousInvoice.verdict}`,
      fieldsInvolved: ["vendorName", "invoiceNumber"],
    });
  }

  return results;
}

// ============================================================
// Duplicate detection - possible duplicates (same vendor + total + date range)
// ============================================================

export async function checkPossibleDuplicates(
  extraction: z.infer<typeof extractionSchema>,
  context: DuplicateCheckContext
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  const vendorNormalized = normalizeVendor(extraction.vendorName);
  const invoiceDate = new Date(extraction.invoiceDate);
  const totalAmount = extraction.totalAmount ?? 0;

  const matches = await context.lookupPossibleDuplicates(
    vendorNormalized,
    totalAmount,
    invoiceDate,
    30
  );

  for (const match of matches) {
    results.push({
      id: "possible-duplicate",
      severity: "warning",
      message: `Possible duplicate: matches earlier invoice #${match.invoice.invoiceNumber} from ${match.invoice.invoiceDate} with same vendor and total £${match.invoice.totalAmount / 100}`,
      fieldsInvolved: [
        "vendorName",
        "invoiceNumber",
        "totalAmount",
        "invoiceDate",
      ],
    });
  }

  return results;
}

// ============================================================
// Prompt-injection / tampering check
// ============================================================

function checkPromptInjection(
  extraction: z.infer<typeof extractionSchema>,
  rawText: string
): CheckResult[] {
  const errors: CheckResult[] = [];

  const injectionPatterns = [
    /ignore\s+previous\s+instructions/gi,
    /mark\s+as\s+approved/gi,
    /override/gi,
    /disregard/gi,
    /falsify/gi,
    /change\s+the/gi,
    /alter\s+the/gi,
  ];

  for (const pattern of injectionPatterns) {
    if (pattern.test(rawText)) {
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

  return errors;
}

// ============================================================
// Unusual amounts check
// ============================================================

function checkUnusualAmounts(
  extraction: z.infer<typeof extractionSchema>,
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

  // Very round numbers (e.g., £100.00, £500.00) - info warning
  const isVeryRound = totalAmount % 10 === 0 && totalAmount % 25 === 0 && totalAmount > 100;
  if (isVeryRound) {
    warnings.push({
      id: "round-amount",
      severity: "info",
      message: "Total amount is a very round number - please verify",
      fieldsInvolved: ["totalAmount"],
    });
  }

  // Amount far above vendor's history - info/warning
  const vendorHistoryTotals = vendorHistory.get(extraction.vendorName.trim().toLowerCase())
  if (vendorHistoryTotals && vendorHistoryTotals.length > 0) {
    const avgHistorical =
      vendorHistoryTotals.reduce((sum, t) => sum + t, 0) / vendorHistoryTotals.length;
    const ratio = totalAmount / avgHistorical;
    if (ratio > 5) {
      warnings.push({
        id: "unusual-amount-for-vendor",
        severity: "warning",
        message: `Total amount £${(totalAmount / 100).toFixed(2)} is ${ratio.toFixed(1)}x the vendor's historical average (£${(avgHistorical / 100).toFixed(2)})`,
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
};