// Tests for lib/invoiceService.ts (reviewer edits, approve, reject, audit).
// Uses a temporary SQLite database; sets TURSO_DATABASE_URL before importing
// the service so lib/db.ts points at the temp file.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@libsql/client";
import { tmpdir } from "os";
import { join } from "path";
import { unlinkSync } from "fs";

let tempDbFile: string;
let setupClient: any;
let svc: typeof import("./invoiceService");
let proc: typeof import("./processInvoice");
let dbModule: typeof import("./db");

const cleanProvider = {
  extract: async () => ({
    vendorName: "Test Vendor",
    vendorTaxId: "TX123456789",
    invoiceNumber: "INV-001",
    invoiceDate: "2026-01-15",
    dueDate: "2026-02-15",
    currency: "GBP",
    lineItems: [
      { description: "Test Item", quantity: 10, unitPrice: 50.0, discount: 0, lineTotal: 500.0 },
    ],
    subtotal: 500.0,
    taxAmount: 100.0,
    taxRate: "0.20",
    totalAmount: 600.0,
    fieldMeta: {
      vendorName: { confidence: 1.0, sourceText: "Test Vendor", found: true },
      invoiceNumber: { confidence: 1.0, sourceText: "INV-001", found: true },
      invoiceDate: { confidence: 1.0, sourceText: "15 Jan 2026", found: true },
      totalAmount: { confidence: 1.0, sourceText: "£600.00", found: true },
    },
    documentNotes: null,
    suspiciousInstructions: null,
    rawText: "",
  }),
};

beforeAll(async () => {
  tempDbFile = join(tmpdir(), `invoice-service-test-${Math.random().toString(36).slice(2, 8)}.db`);
  process.env.TURSO_DATABASE_URL = `file:${tempDbFile}`;
  process.env.TURSO_AUTH_TOKEN = "";

  setupClient = createClient({ url: `file:${tempDbFile}` });
  await setupClient.execute(`
    CREATE TABLE invoices (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT '',
      file_data TEXT,
      file_hash TEXT NOT NULL,
      vendor_name_normalized TEXT NOT NULL,
      invoice_number_normalized TEXT NOT NULL,
      invoice_date TEXT NOT NULL,
      total_amount INTEGER NOT NULL,
      currency TEXT NOT NULL,
      extraction_json TEXT,
      verdict TEXT NOT NULL,
      verdict_reasons_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      reviewed_at TEXT,
      reviewer_edits_json TEXT
    );
  `);
  await setupClient.execute(`
    CREATE TABLE audit_log (
      id TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT NOT NULL
    );
  `);

  dbModule = await import("./db");
  proc = await import("./processInvoice");
  svc = await import("./invoiceService");
});

afterAll(async () => {
  try {
    setupClient?.close();
  } catch {
    // ignore
  }
  try {
    await dbModule?.db.$client.close();
  } catch {
    // ignore
  }
  try {
    unlinkSync(tempDbFile);
  } catch {
    // ignore
  }
});

let seq = 0;

// Each upload gets a unique vendor + invoice number by default so tests do not
// collide on duplicate checks. Pass overrides to deliberately create duplicates.
async function upload(
  bytesText: string,
  overrides: { vendorName?: string; invoiceNumber?: string } = {}
) {
  seq += 1;
  const vendorName = overrides.vendorName ?? `Vendor ${seq}`;
  const invoiceNumber = overrides.invoiceNumber ?? `INV-${seq}`;
  const provider = {
    extract: async () => ({
      vendorName,
      vendorTaxId: "TX123456789",
      invoiceNumber,
      invoiceDate: "2026-01-15",
      dueDate: "2026-02-15",
      currency: "GBP",
      lineItems: [
        { description: "Test Item", quantity: 10, unitPrice: 50.0, discount: 0, lineTotal: 500.0 },
      ],
      subtotal: 500.0,
      taxAmount: 100.0,
      taxRate: "0.20",
      totalAmount: 600.0,
      fieldMeta: {
        vendorName: { confidence: 1.0, sourceText: vendorName, found: true },
        invoiceNumber: { confidence: 1.0, sourceText: invoiceNumber, found: true },
        invoiceDate: { confidence: 1.0, sourceText: "15 Jan 2026", found: true },
        totalAmount: { confidence: 1.0, sourceText: "£600.00", found: true },
      },
      documentNotes: undefined,
      suspiciousInstructions: undefined,
      rawText: "",
    }),
  };
  return proc.processInvoice(
    { bytes: Buffer.from(bytesText), mimeType: "application/pdf", fileName: `${bytesText}.pdf` },
    { provider, db: dbModule.db }
  );
}

describe("invoiceService", () => {
  it("re-checking a clean invoice never matches itself as a duplicate", async () => {
    const uploaded = await upload("self-exclusion");
    expect(uploaded.verdict).toBe("SAFE_TO_APPROVE");
    const extraction = JSON.parse(
      (await dbModule.db.$client.execute({
        sql: "SELECT extraction_json FROM invoices WHERE id = ?",
        args: [uploaded.id],
      })).rows[0].extraction_json as string
    );

    const result: any = await svc.recheckInvoice(uploaded.id, {
      vendorName: extraction.vendorName,
    });
    expect(result.error).toBeUndefined();
    expect(result.invoice.verdict).toBe("SAFE_TO_APPROVE");
    const ids = (result.checks as any[]).map((c) => c.id);
    expect(ids).not.toContain("duplicate-file");
    expect(ids).not.toContain("duplicate-vendor-number");
    expect(ids).not.toContain("possible-duplicate");
  });

  it("a BLOCKED duplicate copy does not make the original invoice's re-check BLOCKED", async () => {
    const original = await upload("original-with-copy");
    expect(original.verdict).toBe("SAFE_TO_APPROVE");

    const copy = await upload("original-with-copy"); // identical bytes -> BLOCKED duplicate-file
    expect(copy.verdict).toBe("BLOCKED");

    const row = await dbModule.db.$client.execute({
      sql: "SELECT extraction_json FROM invoices WHERE id = ?",
      args: [original.id],
    });
    const extraction = JSON.parse(row.rows[0].extraction_json as string);

    const result: any = await svc.recheckInvoice(original.id, {
      vendorName: extraction.vendorName,
    });
    expect(result.error).toBeUndefined();
    expect(result.invoice.verdict).toBe("SAFE_TO_APPROVE");
    const ids = (result.checks as any[]).map((c) => c.id);
    expect(ids).not.toContain("duplicate-file");
    expect(ids).not.toContain("duplicate-vendor-number");
  });

  it("editing total to a wrong value re-runs checks and flips verdict to NEEDS_REVIEW", async () => {
    const uploaded = await upload("edit-total");
    expect(uploaded.verdict).toBe("SAFE_TO_APPROVE");

    const result: any = await svc.recheckInvoice(uploaded.id, { totalAmount: 999 });
    expect(result.invoice.verdict).toBe("NEEDS_REVIEW");
    const ids = (result.checks as any[]).map((c) => c.id);
    expect(ids).toContain("total-math");
  });

  it("approving a BLOCKED invoice requires an explicit override reason, and approve does not change verdict", async () => {
    const first = await upload("blocked-base");
    expect(first.verdict).toBe("SAFE_TO_APPROVE");
    const blocked = await upload("blocked-base"); // identical bytes -> BLOCKED duplicate-file
    expect(blocked.verdict).toBe("BLOCKED");

    const denied: any = await svc.approveInvoice(blocked.id);
    expect(denied.error).toBe("override_required");

    const approved: any = await svc.approveInvoice(blocked.id, "Verified with vendor, one-off reissue");
    expect(approved.invoice.status).toBe("approved");
    expect(approved.invoice.verdict).toBe("BLOCKED");

    const found: any = await svc.getInvoiceWithAudit(blocked.id);
    const approveAudit = found.audit.find((a: any) => a.action === "approved");
    expect(approveAudit).toBeDefined();
    expect(JSON.parse(approveAudit.detailsJson).overrideReason).toBe(
      "Verified with vendor, one-off reissue"
    );
  });

  it("rejecting requires a reason and logs it; reject only changes status", async () => {
    const uploaded = await upload("reject-me");
    const denied: any = await svc.rejectInvoice(uploaded.id, "   ");
    expect(denied.error).toBe("reason_required");

    const rejected: any = await svc.rejectInvoice(uploaded.id, "Wrong vendor");
    expect(rejected.invoice.status).toBe("rejected");
    expect(rejected.invoice.verdict).toBe("SAFE_TO_APPROVE");

    const found: any = await svc.getInvoiceWithAudit(uploaded.id);
    const rejectAudit = found.audit.find((a: any) => a.action === "rejected");
    expect(rejectAudit).toBeDefined();
    expect(JSON.parse(rejectAudit.detailsJson).reason).toBe("Wrong vendor");
  });

  it("listInvoices filters by verdict and status", async () => {
    const all = await svc.listInvoices();
    expect(all.length).toBeGreaterThan(0);
    const blocked = await svc.listInvoices({ verdict: "BLOCKED" });
    expect(blocked.every((r: any) => r.verdict === "BLOCKED")).toBe(true);
    const rejected = await svc.listInvoices({ status: "rejected" });
    expect(rejected.length).toBeGreaterThan(0);
    expect(rejected.every((r: any) => r.status === "rejected")).toBe(true);
  });
});
