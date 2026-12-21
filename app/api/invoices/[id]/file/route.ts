import { NextRequest } from "next/server";
import { getInvoiceFile } from "@/lib/invoiceService";


export async function GET(
  _request: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const file = await getInvoiceFile(id);
  if (!file || !file.fileData) {
    return Response.json({ error: "File not found for this invoice." }, { status: 404 });
  }
  const bytes = Buffer.from(file.fileData, "base64");
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": file.mimeType,
      "Content-Disposition": `inline; filename="${file.fileName.replace(/"/g, "")}"`,
      "Cache-Control": "private, max-age=60",
    },
  });
}
