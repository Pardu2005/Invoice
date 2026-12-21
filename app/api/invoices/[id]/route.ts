import { NextRequest } from "next/server";
import { getInvoiceWithAudit, recheckInvoice } from "@/lib/invoiceService";


function safeParse<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export async function GET(
  _request: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const found = await getInvoiceWithAudit(id);
  if (!found) {
    return Response.json({ error: "Invoice not found." }, { status: 404 });
  }
  const { fileData: _fileData, ...invoice } = found.invoice;
  return Response.json({
    invoice: {
      ...invoice,
      extraction: safeParse(invoice.extractionJson, null),
      checks: safeParse(invoice.verdictReasonsJson, []),
      reviewerEdits: safeParse(invoice.reviewerEditsJson, null),
    },
    audit: found.audit.map((a) => ({
      ...a,
      details: safeParse(a.detailsJson, null),
    })),
  });
}

export async function PATCH(
  request: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const edits = body?.edits ?? body;
  if (!edits || typeof edits !== "object" || Array.isArray(edits)) {
    return Response.json({ error: "Provide an 'edits' object with the changed fields." }, { status: 400 });
  }

  try {
    const result = await recheckInvoice(id, edits);
    if ("error" in result) {
      if (result.error === "not_found") {
        return Response.json({ error: "Invoice not found." }, { status: 404 });
      }
      if (result.error === "validation") {
        return Response.json(
          { error: "Edited values failed validation.", issues: (result as any).issues },
          { status: 400 }
        );
      }
    }
    return Response.json({ invoice: (result as any).invoice, checks: (result as any).checks });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: `Could not re-check invoice: ${message}` }, { status: 500 });
  }
}
