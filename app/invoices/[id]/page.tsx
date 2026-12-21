import Link from "next/link";
import { notFound } from "next/navigation";
import { getInvoiceWithAudit } from "@/lib/invoiceService";
import ReviewClient from "../../components/ReviewClient";

// Data is read live from the database on every request.
export const instant = false;

export const metadata = { title: "Review invoice — SmartDocs" };

function safeParse<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export default async function InvoiceReviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const found = await getInvoiceWithAudit(id);
  if (!found) notFound();

  const { invoice, audit } = found;
  const extraction = safeParse<any>(invoice.extractionJson, {});
  const checks = safeParse<any[]>(invoice.verdictReasonsJson, []);
  const auditEntries = audit.map((a) => ({
    id: a.id,
    timestamp: a.timestamp,
    action: a.action,
    details: safeParse<Record<string, unknown> | null>(a.detailsJson, null),
  }));

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            href="/invoices"
            className="text-sm font-medium text-blue-700 underline hover:text-blue-900"
          >
            ← Back to invoices
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-zinc-900">
            Review invoice
          </h1>
        </div>
        <Link
          href="/"
          className="inline-block rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          Upload another
        </Link>
      </header>

      <ReviewClient
        id={invoice.id}
        fileName={invoice.fileName}
        mimeType={invoice.mimeType}
        initialExtraction={extraction && !extraction.error ? extraction : { error: extraction?.error }}
        initialChecks={Array.isArray(checks) ? checks : []}
        initialVerdict={invoice.verdict}
        initialStatus={invoice.status}
        initialAudit={auditEntries}
      />
    </main>
  );
}
