import Link from "next/link";
import { listInvoices } from "@/lib/invoiceService";
import VerdictBadge, { StatusBadge } from "../components/VerdictBadge";

// Data is read live from the database on every request.
export const instant = false;

export const metadata = { title: "Invoices — SmartDocs" };

const VERDICTS = ["BLOCKED", "NEEDS_REVIEW", "SAFE_TO_APPROVE"];
const STATUSES = ["pending", "approved", "rejected", "blocked", "extraction_failed"];

function formatMoney(minor: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: currency || "GBP",
    }).format((minor || 0) / 100);
  } catch {
    return `${currency || ""} ${((minor || 0) / 100).toFixed(2)}`;
  }
}

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<{ verdict?: string; status?: string }>;
}) {
  const { verdict, status } = await searchParams;
  const rows = await listInvoices({ verdict, status });

  const filterHref = (v?: string, s?: string) => {
    const params = new URLSearchParams();
    if (v) params.set("verdict", v);
    if (s) params.set("status", s);
    const qs = params.toString();
    return qs ? `/invoices?${qs}` : "/invoices";
  };

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 sm:px-6">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-zinc-900">Invoices</h1>
          <p className="mt-1 text-zinc-600">
            {rows.length} invoice{rows.length === 1 ? "" : "s"} shown
          </p>
        </div>
        <nav aria-label="Main">
          <Link
            href="/"
            className="inline-block rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            Upload another
          </Link>
        </nav>
      </header>

      <section aria-label="Filters" className="mb-4 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-zinc-700">Verdict:</span>
          <Link
            href={filterHref(undefined, status)}
            className={`rounded-full border px-3 py-1 text-sm ${
              !verdict ? "border-blue-600 bg-blue-50 text-blue-900" : "border-zinc-300 bg-white text-zinc-700"
            }`}
          >
            All
          </Link>
          {VERDICTS.map((v) => (
            <Link
              key={v}
              href={filterHref(v, status)}
              className={`rounded-full border px-3 py-1 text-sm ${
                verdict === v ? "border-blue-600 bg-blue-50 text-blue-900" : "border-zinc-300 bg-white text-zinc-700"
              }`}
            >
              {v.replace(/_/g, " ")}
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-zinc-700">Status:</span>
          <Link
            href={filterHref(verdict, undefined)}
            className={`rounded-full border px-3 py-1 text-sm ${
              !status ? "border-blue-600 bg-blue-50 text-blue-900" : "border-zinc-300 bg-white text-zinc-700"
            }`}
          >
            All
          </Link>
          {STATUSES.map((s) => (
            <Link
              key={s}
              href={filterHref(verdict, s)}
              className={`rounded-full border px-3 py-1 text-sm ${
                status === s ? "border-blue-600 bg-blue-50 text-blue-900" : "border-zinc-300 bg-white text-zinc-700"
              }`}
            >
              {s.replace(/_/g, " ")}
            </Link>
          ))}
        </div>
      </section>

      <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white shadow-sm">
        <table className="min-w-full divide-y divide-zinc-200 text-left text-sm">
          <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-600">
            <tr>
              <th className="px-3 py-3">File</th>
              <th className="px-3 py-3">Vendor</th>
              <th className="px-3 py-3">Invoice #</th>
              <th className="px-3 py-3">Date</th>
              <th className="px-3 py-3 text-right">Total</th>
              <th className="px-3 py-3">Verdict</th>
              <th className="px-3 py-3">Status</th>
              <th className="px-3 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-10 text-center text-zinc-600">
                  No invoices yet.{" "}
                  <Link href="/" className="font-medium text-blue-700 underline">
                    Upload one
                  </Link>
                  .
                </td>
              </tr>
            )}
            {rows.map((row) => (
              <tr key={row.id} className="hover:bg-zinc-50">
                <td className="px-3 py-3 font-medium text-zinc-900">{row.fileName}</td>
                <td className="px-3 py-3 text-zinc-700">{row.vendorNameNormalized || "—"}</td>
                <td className="px-3 py-3 text-zinc-700">{row.invoiceNumberNormalized || "—"}</td>
                <td className="px-3 py-3 text-zinc-700">{row.invoiceDate || "—"}</td>
                <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums text-zinc-900">
                  {row.currency || row.totalAmount
                    ? formatMoney(row.totalAmount, row.currency)
                    : "—"}
                </td>
                <td className="px-3 py-3">
                  <VerdictBadge verdict={row.verdict} size="sm" />
                </td>
                <td className="px-3 py-3">
                  <StatusBadge status={row.status} />
                </td>
                <td className="px-3 py-3 text-right">
                  <Link
                    href={`/invoices/${row.id}`}
                    className="font-medium text-blue-700 underline hover:text-blue-900"
                  >
                    Review
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
