// Database schema for SQLite (local dev) and Turso (production)
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { randomUUID } from "crypto";

export const invoices = sqliteTable("invoices", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  createdAt: text("created_at").notNull().$defaultFn(() => new Date().toISOString()),
  fileName: text("file_name").notNull(),
  mimeType: text("mime_type").notNull().default(""),
  fileData: text("file_data"), // base64 of the uploaded file, for preview
  fileHash: text("file_hash").notNull(), // SHA-256 of the uploaded file
  vendorNameNormalized: text("vendor_name_normalized").notNull(), // lowercase, stripped
  invoiceNumberNormalized: text("invoice_number_normalized").notNull(), // lowercase, stripped
  invoiceDate: text("invoice_date").notNull(), // ISO YYYY-MM-DD
  totalAmount: integer("total_amount").notNull(), // integer minor units
  currency: text("currency").notNull(), // ISO 4217, no default
  extractionJson: text("extraction_json"), // raw extraction JSON
  verdict: text("verdict").notNull(), // BLOCKED | NEEDS_REVIEW | SAFE_TO_APPROVE
  verdictReasonsJson: text("verdict_reasons_json"), // JSON array of check results
  status: text("status").notNull().default("pending"), // pending | approved | rejected | blocked | extraction_failed
  reviewedAt: text("reviewed_at"),
  reviewerEditsJson: text("reviewer_edits_json"),
});

export const auditLog = sqliteTable("audit_log", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  invoiceId: text("invoice_id").notNull(),
  timestamp: text("timestamp").notNull().$defaultFn(() => new Date().toISOString()),
  action: text("action").notNull(), // upload, edit, approve, reject
  detailsJson: text("details_json").notNull(), // JSON with action-specific details
});
