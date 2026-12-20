import type { CheckResult } from "./checks";

// Verdict logic: math error / prompt injection = NEEDS_REVIEW
// BLOCKED only for duplicate file, duplicate vendor+invoice number, unextractable doc

export function determineVerdict(allChecks: CheckResult[]): {
  verdict: "BLOCKED" | "NEEDS_REVIEW" | "SAFE_TO_APPROVE";
  errors: CheckResult[];
  warnings: CheckResult[];
} {
  const flat = (allChecks as any[]).flat() as CheckResult[];
  const errors = flat.filter((c) => c.severity === "error");
  const warnings = flat.filter((c) => c.severity === "warning");

  // BLOCKED: duplicate file, duplicate vendor + invoice number
  const blockedIds = new Set(["duplicate-file", "duplicate-vendor-number"]);

  const blockedErrors = errors.filter((e) => blockedIds.has(e.id));
  if (blockedErrors.length > 0) {
    return { verdict: "BLOCKED", errors: blockedErrors, warnings };
  }

  // Any other error or warning -> a human must look. Fail toward review, never toward safe.
  const otherErrors = errors.filter((e) => !blockedIds.has(e.id));
  if (otherErrors.length > 0 || warnings.length > 0) {
    return { verdict: "NEEDS_REVIEW", errors: otherErrors, warnings };
  }

  return { verdict: "SAFE_TO_APPROVE", errors: [], warnings };
}