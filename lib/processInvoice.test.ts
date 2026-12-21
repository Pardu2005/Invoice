// Test file for lib/processInvoice.ts
// Uses a temporary SQLite database and a fake provider.
// The fake provider is a STUB used only in automated tests (never in the app).

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { drizzle } from "drizzle-orm/libsql";
import { createClient } from "@libsql/client";
import { tmpdir } from "os";
import { join } from "path";
import { unlinkSync } from "fs";

import { processInvoice } from "./processInvoice";

// Fake provider that returns predetermined extraction results
const fakeProvider = {
  extract: async (_input: {
    bytes: Buffer;
    mimeType: string;
    fileName?: string;
  }): Promise<any> => {
    return {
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
    };
  },
};

// Temporary database setup
let tempDbClient: any;
let tempDb: any;
let tempDbFile: string;

beforeEach(async () => {
  const randomSuffix = Math.random().toString(36).substring(2, 8);
  tempDbFile = join(tmpdir(), `invoice-test-${randomSuffix}.db`);
  tempDbClient = createClient({ url: `file:${tempDbFile}` });
  tempDb = drizzle(tempDbClient);

  // Create tables using the exact snake_case column names from lib/schema.ts
  await tempDbClient.execute(`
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
  await tempDbClient.execute(`
    CREATE TABLE audit_log (
      id TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      action TEXT NOT NULL,
      details_json TEXT NOT NULL
    );
  `);
});

afterEach(async () => {
  tempDb = null;
  try {
    tempDbClient?.close();
  } catch {
    // ignore
  }
  try {
    unlinkSync(tempDbFile);
  } catch {
    // ignore if already removed
  }
});

describe("processInvoice", () => {
  it("1. clean fake extraction -> SAFE_TO_APPROVE with pending status", async () => {
    const input = {
      bytes: Buffer.from("fake invoice data"),
      mimeType: "application/pdf",
      fileName: "test-invoice.pdf",
    };

    const result = await processInvoice(input, {
      provider: fakeProvider,
      db: tempDb,
    });

    expect(result).toBeDefined();
    expect(result.verdict).toBe("SAFE_TO_APPROVE");
    expect(result.status).toBe("pending");
    expect(result.fileHash).toBeDefined();
    expect(result.vendorNameNormalized).toBe("test vendor");
    expect(result.totalAmount).toBe(60000); // minor units
  });

  it("2. same bytes uploaded twice -> second is BLOCKED with duplicate-file", async () => {
    const input = {
      bytes: Buffer.from("fake invoice data"),
      mimeType: "application/pdf",
      fileName: "test-invoice.pdf",
    };

    const firstResult = await processInvoice(input, { provider: fakeProvider, db: tempDb });
    expect(firstResult.verdict).toBe("SAFE_TO_APPROVE");

    // The exact-file duplicate is caught before any LLM call.
    let secondExtractCalls = 0;
    const countingProvider = {
      extract: async (input: any) => {
        secondExtractCalls += 1;
        return fakeProvider.extract(input);
      },
    };
    const secondResult = await processInvoice(input, {
      provider: countingProvider,
      db: tempDb,
    });

    expect(secondExtractCalls).toBe(0);
    expect(secondResult.verdict).toBe("BLOCKED");
    expect(secondResult.status).toBe("blocked");
    expect(secondResult.duplicateType).toBe("fileHash");
  });

  it("3. different bytes but same vendor + invoice number -> BLOCKED with duplicate-vendor-number", async () => {
    const input1 = {
      bytes: Buffer.from("different invoice data 1"),
      mimeType: "application/pdf",
      fileName: "invoice-01.pdf",
    };

    const firstResult = await processInvoice(input1, { provider: fakeProvider, db: tempDb });
    expect(firstResult.verdict).toBe("SAFE_TO_APPROVE");

    const input2 = {
      bytes: Buffer.from("different invoice data 2"),
      mimeType: "application/pdf",
      fileName: "invoice-02.pdf",
    };

    const secondResult = await processInvoice(input2, { provider: fakeProvider, db: tempDb });

    expect(secondResult.verdict).toBe("BLOCKED");
    expect(secondResult.status).toBe("blocked");
    expect(secondResult.duplicateType).toBe("vendorNumber");
  });

  it("4. provider throws -> row saved with status extraction_failed", async () => {
    const throwingProvider = {
      extract: async () => {
        throw new Error("Simulated extraction failure");
      },
    };

    const input = {
      bytes: Buffer.from("test data"),
      mimeType: "application/pdf",
      fileName: "test.pdf",
    };

    const result = await processInvoice(input, {
      provider: throwingProvider as any,
      db: tempDb,
    });

    expect(result.status).toBe("extraction_failed");
    expect(result.verdict).toBe("NEEDS_REVIEW");
  });

  it("5. same vendor + total + date but different invoice number -> NEEDS_REVIEW with possible-duplicate warning", async () => {
    const first = await processInvoice(
      { bytes: Buffer.from("possible dup 1"), mimeType: "application/pdf", fileName: "p1.pdf" },
      { provider: fakeProvider, db: tempDb }
    );
    expect(first.verdict).toBe("SAFE_TO_APPROVE");

    const differentNumberProvider = {
      extract: async () => ({
        ...(await fakeProvider.extract({ bytes: Buffer.alloc(0), mimeType: "application/pdf" })),
        invoiceNumber: "INV-999",
      }),
    };

    const second = await processInvoice(
      { bytes: Buffer.from("possible dup 2"), mimeType: "application/pdf", fileName: "p2.pdf" },
      { provider: differentNumberProvider, db: tempDb }
    );

    expect(second.verdict).toBe("NEEDS_REVIEW");
    expect(second.duplicateType).toBe("vendor-total-date");
  });

  it("6. same vendor + total but different invoice number and different date -> not a duplicate", async () => {
    await processInvoice(
      { bytes: Buffer.from("not dup 1"), mimeType: "application/pdf", fileName: "n1.pdf" },
      { provider: fakeProvider, db: tempDb }
    );

    const laterInvoiceProvider = {
      extract: async () => ({
        ...(await fakeProvider.extract({ bytes: Buffer.alloc(0), mimeType: "application/pdf" })),
        invoiceNumber: "INV-002",
        invoiceDate: "2026-03-20",
        dueDate: "2026-04-20",
      }),
    };

    const second = await processInvoice(
      { bytes: Buffer.from("not dup 2"), mimeType: "application/pdf", fileName: "n2.pdf" },
      { provider: laterInvoiceProvider, db: tempDb }
    );

    expect(second.verdict).toBe("SAFE_TO_APPROVE");
    expect(second.duplicateType).toBeUndefined();
  });

  it("7. a failed extraction does not block a later retry of the same bytes as a duplicate", async () => {
    const throwingProvider = {
      extract: async () => {
        throw new Error("Simulated extraction failure");
      },
    };
    const input = {
      bytes: Buffer.from("retry-after-failure"),
      mimeType: "application/pdf",
      fileName: "retry.pdf",
    };

    const failed = await processInvoice(input, { provider: throwingProvider as any, db: tempDb });
    expect(failed.status).toBe("extraction_failed");
    expect(failed.verdict).toBe("NEEDS_REVIEW");

    const retried = await processInvoice(input, { provider: fakeProvider, db: tempDb });
    expect(retried.status).toBe("pending");
    expect(retried.verdict).toBe("SAFE_TO_APPROVE");
    expect(retried.duplicateType).toBeUndefined();
  });
});
