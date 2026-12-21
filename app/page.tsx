import Link from "next/link";
import UploadForm from "./components/UploadForm";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-8 px-4 py-10 sm:px-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-zinc-900">
            Invoice intake
          </h1>
          <p className="mt-1 text-zinc-600">
            The model extracts. Deterministic checks verify. You make the final call.
          </p>
        </div>
        <nav aria-label="Main">
          <Link
            href="/invoices"
            className="inline-block rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            View all invoices
          </Link>
        </nav>
      </header>

      <section aria-labelledby="upload-heading" className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
        <h2 id="upload-heading" className="text-xl font-semibold text-zinc-900">
          Upload an invoice
        </h2>
        <p className="mb-4 mt-1 text-sm text-zinc-600">
          The file is hashed, extracted, validated and checked for duplicates. Extraction
          can take up to a couple of minutes.
        </p>
        <UploadForm />
      </section>

      <section className="rounded-2xl border border-zinc-200 bg-white p-6 text-sm text-zinc-700 shadow-sm">
        <h2 className="text-base font-semibold text-zinc-900">How verdicts work</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            <strong>BLOCKED</strong> — the exact same file, or the same vendor + invoice number, was already uploaded.
          </li>
          <li>
            <strong>NEEDS_REVIEW</strong> — any math error, low-confidence field, warning, or instruction-like text in the document.
          </li>
          <li>
            <strong>SAFE_TO_APPROVE</strong> — no errors, no warnings, and every critical field has confidence ≥ 85%.
          </li>
        </ul>
        <p className="mt-3">
          No invoice is ever auto-approved: a human always clicks Approve or Reject.
        </p>
      </section>
    </main>
  );
}
