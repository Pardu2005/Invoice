import { NextRequest } from "next/server";
import { rejectInvoice } from "@/lib/invoiceService";


export async function POST(
  request: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  let body: any = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  try {
    const result = await rejectInvoice(id, body?.reason ?? "");
    if ("error" in result) {
      if (result.error === "not_found") {
        return Response.json({ error: "Invoice not found." }, { status: 404 });
      }
      if (result.error === "reason_required") {
        return Response.json(
          { error: "A rejection reason is required." },
          { status: 400 }
        );
      }
    }
    return Response.json({ invoice: (result as any).invoice });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: `Could not reject invoice: ${message}` }, { status: 500 });
  }
}
