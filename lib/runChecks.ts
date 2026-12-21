// Shared deterministic check runner: used by upload (processInvoice) and
// by reviewer-edit re-checks (PATCH /api/invoices/[id]).

import { z } from "zod";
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
} from "./checks";

export type Extraction = z.infer<typeof extractionSchema>;

export async function runAllChecks(
  data: Extraction,
  fileHash: string,
  context: DuplicateCheckContext,
  rawText: string = ""
): Promise<CheckResult[]> {
  const checks: CheckResult[] = [];

  // Duplicate checks (database-backed)
  checks.push(...(await checkExactFileDuplicate(fileHash, context)));
  checks.push(...(await checkSameVendorInvoiceNumber(data, context)));
  checks.push(...(await checkPossibleDuplicates(data, context)));

  // Deterministic checks (pure)
  checks.push(...checkRequiredFieldsPresent(data));
  checks.push(...checkLineItemMath(data));
  checks.push(...checkSubtotal(data));
  checks.push(...checkTotalMath(data));
  checks.push(...checkDateSanity(data));
  checks.push(...checkCurrencySanity(data));
  checks.push(...checkLowConfidenceFields(data));
  checks.push(...checkLowAmount(data));
  checks.push(...checkPromptInjection(data, rawText));
  checks.push(...checkUnusualAmounts(data));

  return checks;
}

export function duplicateTypeFromChecks(checks: CheckResult[]): string | undefined {
  if (checks.some((c) => c.id === "duplicate-file")) return "fileHash";
  if (checks.some((c) => c.id === "duplicate-vendor-number")) return "vendorNumber";
  if (checks.some((c) => c.id === "possible-duplicate")) return "vendor-total-date";
  return undefined;
}
