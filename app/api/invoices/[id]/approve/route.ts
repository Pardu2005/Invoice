import { NextRequest } from "next/server";
import { approveInvoice } from "@/lib/invoiceService";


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
    const result = await approveInvoice(id, body?.overrideReason);
    if ("error" in result) {
      if (result.error === "not_found") {
        return Response.json({ error: "Invoice not found." }, { status: 404 });
      }
      if (result.error === "override_required") {
        return Response.json(
          {
            error:
              "This invoice is BLOCKED. Approving it requires an explicit override reason.",
          },
          { status: 409 }
        );
      }
    }
    return Response.json({ invoice: (result as any).invoice });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: `Could not approve invoice: ${message}` }, { status: 500 });
  }
}
