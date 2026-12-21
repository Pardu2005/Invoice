// Invoice persistence helpers used by the API routes.
// All reviewer actions write an audit-log row and never let the client
// dictate the verdict: checks are always re-run server-side.

import { and, desc, eq } from "drizzle-orm";
import crypto from "crypto";
import { db } from "./db";
import { invoices, auditLog } from "./schema";
import { extractionSchema, normalizeVendor, normalizeInvoiceNumber } from "./checks";
import { determineVerdict } from "./determineVerdict";
import { buildDuplicateCheckContext, fileHash } from "./processInvoice";
import { runAllChecks, duplicateTypeFromChecks } from "./runChecks";

export type InvoiceRow = typeof invoices.$inferSelect;
export type AuditRow = typeof auditLog.$inferSelect;

export async function listInvoices(filters?: { verdict?: string; status?: string }) {
  const conditions = [];
  if (filters?.verdict) conditions.push(eq(invoices.verdict, filters.verdict));
  if (filters?.status) conditions.push(eq(invoices.status, filters.status));

  const query = db.select().from(invoices);
  const rows =
    conditions.length > 0
      ? await query.where(and(...conditions)).orderBy(desc(invoices.createdAt))
      : await query.orderBy(desc(invoices.createdAt));
  return rows;
}

export async function getInvoiceWithAudit(id: string) {
  const rows = await db.select().from(invoices).where(eq(invoices.id, id));
  if (rows.length === 0) return null;
  const audit = await db
    .select()
    .from(auditLog)
    .where(eq(auditLog.invoiceId, id))
    .orderBy(auditLog.timestamp);
  return { invoice: rows[0], audit };
}

export async function getInvoiceFile(id: string) {
  const rows = await db.select().from(invoices).where(eq(invoices.id, id));
  if (rows.length === 0) return null;
  return {
    fileName: rows[0].fileName,
    mimeType: rows[0].mimeType || "application/octet-stream",
    fileData: rows[0].fileData,
  };
}

export async function recheckInvoice(
  id: string,
  edits: Record<string, unknown>
) {
  const rows = await db.select().from(invoices).where(eq(invoices.id, id));
  if (rows.length === 0) return { error: "not_found" as const };
  const row = rows[0];

  let current: Record<string, any> = {};
  try {
    current = JSON.parse(row.extractionJson || "{}");
  } catch {
    current = {};
  }
  if (current && typeof current === "object" && "error" in current) {
    current = {};
  }

  const merged = { ...current, ...edits };
  const parsed = extractionSchema.safeParse(merged);
  if (!parsed.success) {
    return {
      error: "validation" as const,
      issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    };
  }
  const data = parsed.data;

  // Re-run checks server-side. Exclude this invoice from duplicate lookups so
  // re-checking an invoice never matches itself.
  const context = buildDuplicateCheckContext(db, id);
  const rawText = typeof current.rawText === "string" ? current.rawText : "";
  const checks = await runAllChecks(data, row.fileHash, context, rawText);
  const { verdict } = determineVerdict(checks);
  const status = verdict === "BLOCKED" ? "blocked" : "pending";
  const minorTotal = Math.round((data.totalAmount ?? 0) * 100);

  await db
    .update(invoices)
    .set({
      extractionJson: JSON.stringify({ ...merged, ...data }),
      vendorNameNormalized: normalizeVendor(data.vendorName),
      invoiceNumberNormalized: normalizeInvoiceNumber(data.invoiceNumber),
      invoiceDate: data.invoiceDate ?? "",
      totalAmount: minorTotal,
      currency: data.currency ?? "",
      verdict,
      verdictReasonsJson: JSON.stringify(checks),
      status,
      reviewerEditsJson: JSON.stringify(edits),
    })
    .where(eq(invoices.id, id));

  await db.insert(auditLog).values({
    invoiceId: id,
    action: "edited",
    detailsJson: JSON.stringify({ edits, verdict, duplicateType: duplicateTypeFromChecks(checks) }),
  });

  return { invoice: { ...row, verdict, status, extractionJson: JSON.stringify({ ...merged, ...data }), verdictReasonsJson: JSON.stringify(checks), totalAmount: minorTotal }, checks };
}

export async function approveInvoice(id: string, overrideReason?: string) {
  const rows = await db.select().from(invoices).where(eq(invoices.id, id));
  if (rows.length === 0) return { error: "not_found" as const };
  const row = rows[0];

  if (row.verdict === "BLOCKED" && !overrideReason?.trim()) {
    return { error: "override_required" as const };
  }

  const now = new Date().toISOString();
  await db
    .update(invoices)
    .set({ status: "approved", reviewedAt: now })
    .where(eq(invoices.id, id));

  await db.insert(auditLog).values({
    invoiceId: id,
    action: "approved",
    detailsJson: JSON.stringify({
      verdictAtApproval: row.verdict,
      overrideReason: overrideReason?.trim() || null,
    }),
  });

  return { invoice: { ...row, status: "approved", reviewedAt: now } };
}

export async function rejectInvoice(id: string, reason: string) {
  if (!reason || !reason.trim()) {
    return { error: "reason_required" as const };
  }
  const rows = await db.select().from(invoices).where(eq(invoices.id, id));
  if (rows.length === 0) return { error: "not_found" as const };
  const row = rows[0];

  const now = new Date().toISOString();
  await db
    .update(invoices)
    .set({ status: "rejected", reviewedAt: now })
    .where(eq(invoices.id, id));

  await db.insert(auditLog).values({
    invoiceId: id,
    action: "rejected",
    detailsJson: JSON.stringify({ reason: reason.trim(), verdictAtRejection: row.verdict }),
  });

  return { invoice: { ...row, status: "rejected", reviewedAt: now } };
}

export { fileHash, crypto };
