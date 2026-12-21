import { NextRequest } from "next/server";
import { processInvoice } from "@/lib/processInvoice";
import { listInvoices } from "@/lib/invoiceService";

// Vercel Hobby with Fluid Compute allows up to 300s. Slowest observed real extraction: 174s.
export const maxDuration = 300;

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB (Vercel request cap is ~4.5 MB)
const ALLOWED_TYPES = ["application/pdf", "image/png", "image/jpeg"];

export async function GET(request: NextRequest) {
  try {
    const verdict = request.nextUrl.searchParams.get("verdict") || undefined;
    const status = request.nextUrl.searchParams.get("status") || undefined;
    const rows = await listInvoices({ verdict, status });
    // Do not ship base64 file data in list responses.
    const invoices = rows.map(({ fileData: _fileData, ...rest }) => rest);
    return Response.json({ invoices });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: `Could not list invoices: ${message}` }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json(
      { error: "Upload must be multipart/form-data with a 'file' field." },
      { status: 400 }
    );
  }

  const file = form.get("file");
  if (!file || typeof file === "string") {
    return Response.json({ error: "No file was provided. Choose a PDF, PNG or JPG invoice." }, { status: 400 });
  }

  const mimeType = file.type;
  if (!ALLOWED_TYPES.includes(mimeType)) {
    return Response.json(
      {
        error: `Unsupported file type "${mimeType || "unknown"}". Please upload a PDF, PNG or JPG file.`,
      },
      { status: 415 }
    );
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length === 0) {
    return Response.json({ error: "The uploaded file is empty." }, { status: 400 });
  }
  if (bytes.length > MAX_UPLOAD_BYTES) {
    return Response.json(
      {
        error: `File is too large (${(bytes.length / (1024 * 1024)).toFixed(2)} MB). The maximum upload size is 4 MB.`,
      },
      { status: 413 }
    );
  }

  try {
    const result = await processInvoice({
      bytes,
      mimeType,
      fileName: file.name || "upload",
    });
    return Response.json(result, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return Response.json({ error: `Could not process invoice: ${message}` }, { status: 500 });
  }
}
