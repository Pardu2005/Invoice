"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import VerdictBadge, { StatusBadge } from "./VerdictBadge";

type CheckResult = {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
  fieldsInvolved?: string[];
};

type FieldMeta = { confidence?: number; sourceText?: string; found?: boolean };

type Extraction = {
  vendorName?: string;
  invoiceNumber?: string;
  invoiceDate?: string;
  dueDate?: string;
  currency?: string;
  subtotal?: number;
  taxAmount?: number;
  totalAmount?: number;
  lineItems?: Array<{
    description?: string;
    quantity?: number;
    unitPrice?: number;
    discount?: number;
    lineTotal?: number;
  }>;
  fieldMeta?: Record<string, FieldMeta>;
  documentNotes?: string;
  suspiciousInstructions?: string | null;
  error?: string;
};

type AuditEntry = {
  id: string;
  timestamp: string;
  action: string;
  details?: Record<string, unknown> | null;
};

type Props = {
  id: string;
  fileName: string;
  mimeType: string;
  initialExtraction: Extraction;
  initialChecks: CheckResult[];
  initialVerdict: string;
  initialStatus: string;
  initialAudit: AuditEntry[];
};

const CRITICAL = ["vendorName", "invoiceNumber", "invoiceDate", "totalAmount"];

function confidenceOf(extraction: Extraction, field: string): number | null {
  const meta = extraction.fieldMeta?.[field];
  if (!meta || typeof meta.confidence !== "number") return null;
  return meta.confidence;
}

function isLowConfidence(extraction: Extraction, field: string): boolean {
  if (!CRITICAL.includes(field)) return false;
  const c = confidenceOf(extraction, field);
  return c === null || c < 0.85;
}

function confidenceLabel(extraction: Extraction, field: string): string {
  const c = confidenceOf(extraction, field);
  if (c === null) return "no confidence reported";
  return `${Math.round(c * 100)}% confidence`;
}

function fieldClasses(low: boolean): string {
  return `w-full rounded-lg border px-3 py-2 text-sm text-zinc-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
    low ? "border-amber-500 bg-amber-50" : "border-zinc-300 bg-white"
  }`;
}

export default function ReviewClient({
  id,
  fileName,
  mimeType,
  initialExtraction,
  initialChecks,
  initialVerdict,
  initialStatus,
  initialAudit,
}: Props) {
  const [extraction, setExtraction] = useState<Extraction>(initialExtraction);
  const [checks, setChecks] = useState<CheckResult[]>(initialChecks);
  const [verdict, setVerdict] = useState<string>(initialVerdict);
  const [status, setStatus] = useState<string>(initialStatus);
  const [audit, setAudit] = useState<AuditEntry[]>(initialAudit);

  const [vendorName, setVendorName] = useState(initialExtraction.vendorName ?? "");
  const [invoiceNumber, setInvoiceNumber] = useState(initialExtraction.invoiceNumber ?? "");
  const [invoiceDate, setInvoiceDate] = useState(initialExtraction.invoiceDate ?? "");
  const [currency, setCurrency] = useState(initialExtraction.currency ?? "");
  const [subtotal, setSubtotal] = useState(String(initialExtraction.subtotal ?? ""));
  const [taxAmount, setTaxAmount] = useState(String(initialExtraction.taxAmount ?? ""));
  const [totalAmount, setTotalAmount] = useState(String(initialExtraction.totalAmount ?? ""));

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const [overrideReason, setOverrideReason] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const pendingEdits = useRef<Record<string, unknown>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshAudit = useCallback(async () => {
    try {
      const res = await fetch(`/api/invoices/${id}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.audit)) setAudit(data.audit);
    } catch {
      // Audit refresh is best-effort; the review state is already updated.
    }
  }, [id]);

  const commitEdits = useCallback(async () => {
    const edits = pendingEdits.current;
    if (Object.keys(edits).length === 0) return;
    pendingEdits.current = {};
    setSaving(true);
    setSaveError(null);
    setSavedNotice(null);
    try {
      const res = await fetch(`/api/invoices/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ edits }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSaveError(data?.error || `Could not re-check (HTTP ${res.status}).`);
        return;
      }
      if (data.invoice) {
        setVerdict(data.invoice.verdict);
        setStatus(data.invoice.status);
      }
      if (Array.isArray(data.checks)) setChecks(data.checks);
      if (data.invoice?.extractionJson) {
        try {
          const parsed = JSON.parse(data.invoice.extractionJson);
          if (parsed && !parsed.error) setExtraction(parsed);
        } catch {
          // ignore parse issues, keep prior extraction
        }
      }
      setSavedNotice("Saved — checks re-run on the server.");
      void refreshAudit();
    } catch (err) {
      setSaveError(
        `Network error while saving: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setSaving(false);
    }
  }, [id, refreshAudit]);

  const queueEdit = useCallback(
    (field: string, value: unknown) => {
      pendingEdits.current = { ...pendingEdits.current, [field]: value };
      setSavedNotice(null);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void commitEdits();
      }, 700);
    },
    [commitEdits]
  );

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  function parseMoneyInput(value: string): number {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  async function doAction(action: "approve" | "reject") {
    setActionError(null);
    setActionBusy(true);
    try {
      const body =
        action === "approve"
          ? { overrideReason: overrideReason.trim() || undefined }
          : { reason: rejectReason.trim() };
      const res = await fetch(`/api/invoices/${id}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setActionError(data?.error || `Action failed (HTTP ${res.status}).`);
        return;
      }
      if (data.invoice) {
        setStatus(data.invoice.status);
        if (data.invoice.verdict) setVerdict(data.invoice.verdict);
      }
      if (action === "reject") setRejectReason("");
      if (action === "approve") setOverrideReason("");
      await refreshAudit();
    } catch (err) {
      setActionError(
        `Network error: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setActionBusy(false);
    }
  }

  const isPdf = mimeType === "application/pdf";
  const decided = status === "approved" || status === "rejected";
  const canApproveBlocked = verdict === "BLOCKED" && overrideReason.trim().length > 0;

  const reasons = checks.filter((c) => c.severity === "error" || c.severity === "warning");

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {/* Left: preview */}
      <section aria-labelledby="preview-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="preview-heading" className="text-lg font-semibold text-zinc-900">
            Original document
          </h2>
          <a
            href={`/api/invoices/${id}/file`}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-medium text-blue-700 underline hover:text-blue-900"
          >
            Open in new tab
          </a>
        </div>
        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-zinc-100">
          {isPdf ? (
            <iframe
              title={`Preview of ${fileName}`}
              src={`/api/invoices/${id}/file`}
              className="h-[70vh] w-full bg-white"
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/invoices/${id}/file`}
              alt={`Uploaded invoice ${fileName}`}
              className="max-h-[70vh] w-full object-contain"
            />
          )}
        </div>
        <p className="text-sm text-zinc-600">{fileName}</p>
      </section>

      {/* Right: verdict + fields + actions */}
      <div className="space-y-6">
        <section aria-labelledby="verdict-heading" className="space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="verdict-heading" className="text-lg font-semibold text-zinc-900">
              Verdict
            </h2>
            <VerdictBadge verdict={verdict} size="lg" />
            <StatusBadge status={status} />
          </div>

          <div
            role="status"
            aria-live="polite"
            className={`rounded-xl border p-4 ${
              verdict === "BLOCKED"
                ? "border-red-300 bg-red-50"
                : verdict === "NEEDS_REVIEW"
                  ? "border-amber-300 bg-amber-50"
                  : "border-green-300 bg-green-50"
            }`}
          >
            {reasons.length === 0 ? (
              <p className="text-sm text-zinc-800">
                No errors or warnings were found. You still make the final call.
              </p>
            ) : (
              <ul className="space-y-2 text-sm text-zinc-900">
                {reasons.map((c, i) => (
                  <li key={`${c.id}-${i}`} className="flex gap-2">
                    <span aria-hidden="true" className="shrink-0">
                      {c.severity === "error" ? "⛔" : "⚠️"}
                    </span>
                    <span>
                      <strong className="font-semibold">
                        {c.severity === "error" ? "Error" : "Warning"} ({c.id}):
                      </strong>{" "}
                      {c.message}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section aria-labelledby="fields-heading" className="space-y-4 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="fields-heading" className="text-lg font-semibold text-zinc-900">
              Extracted fields
            </h2>
            <div aria-live="polite" className="text-sm">
              {saving && <span className="text-zinc-600">Re-checking…</span>}
              {!saving && savedNotice && (
                <span className="text-green-800">{savedNotice}</span>
              )}
            </div>
          </div>

          {extraction.error && (
            <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <strong className="font-semibold">Extraction failed:</strong>{" "}
              {extraction.error}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="vendorName" className="mb-1 block text-sm font-medium text-zinc-800">
                Vendor name
              </label>
              <input
                id="vendorName"
                value={vendorName}
                onChange={(e) => {
                  setVendorName(e.target.value);
                  queueEdit("vendorName", e.target.value);
                }}
                aria-describedby="vendorName-conf"
                className={fieldClasses(isLowConfidence(extraction, "vendorName"))}
              />
              <p
                id="vendorName-conf"
                className={`mt-1 text-xs ${
                  isLowConfidence(extraction, "vendorName")
                    ? "font-medium text-amber-800"
                    : "text-zinc-500"
                }`}
              >
                {isLowConfidence(extraction, "vendorName") ? "Low confidence: " : ""}
                {confidenceLabel(extraction, "vendorName")}
              </p>
            </div>

            <div>
              <label htmlFor="invoiceNumber" className="mb-1 block text-sm font-medium text-zinc-800">
                Invoice number
              </label>
              <input
                id="invoiceNumber"
                value={invoiceNumber}
                onChange={(e) => {
                  setInvoiceNumber(e.target.value);
                  queueEdit("invoiceNumber", e.target.value);
                }}
                aria-describedby="invoiceNumber-conf"
                className={fieldClasses(isLowConfidence(extraction, "invoiceNumber"))}
              />
              <p
                id="invoiceNumber-conf"
                className={`mt-1 text-xs ${
                  isLowConfidence(extraction, "invoiceNumber")
                    ? "font-medium text-amber-800"
                    : "text-zinc-500"
                }`}
              >
                {isLowConfidence(extraction, "invoiceNumber") ? "Low confidence: " : ""}
                {confidenceLabel(extraction, "invoiceNumber")}
              </p>
            </div>

            <div>
              <label htmlFor="invoiceDate" className="mb-1 block text-sm font-medium text-zinc-800">
                Invoice date (YYYY-MM-DD)
              </label>
              <input
                id="invoiceDate"
                value={invoiceDate}
                onChange={(e) => {
                  setInvoiceDate(e.target.value);
                  queueEdit("invoiceDate", e.target.value);
                }}
                aria-describedby="invoiceDate-conf"
                className={fieldClasses(isLowConfidence(extraction, "invoiceDate"))}
              />
              <p
                id="invoiceDate-conf"
                className={`mt-1 text-xs ${
                  isLowConfidence(extraction, "invoiceDate")
                    ? "font-medium text-amber-800"
                    : "text-zinc-500"
                }`}
              >
                {isLowConfidence(extraction, "invoiceDate") ? "Low confidence: " : ""}
                {confidenceLabel(extraction, "invoiceDate")}
              </p>
            </div>

            <div>
              <label htmlFor="currency" className="mb-1 block text-sm font-medium text-zinc-800">
                Currency (ISO 4217)
              </label>
              <input
                id="currency"
                value={currency}
                onChange={(e) => {
                  const v = e.target.value.toUpperCase();
                  setCurrency(v);
                  queueEdit("currency", v);
                }}
                className={fieldClasses(false)}
              />
            </div>

            <div>
              <label htmlFor="subtotal" className="mb-1 block text-sm font-medium text-zinc-800">
                Subtotal
              </label>
              <input
                id="subtotal"
                inputMode="decimal"
                value={subtotal}
                onChange={(e) => {
                  setSubtotal(e.target.value);
                  queueEdit("subtotal", parseMoneyInput(e.target.value));
                }}
                className={fieldClasses(false)}
              />
            </div>

            <div>
              <label htmlFor="taxAmount" className="mb-1 block text-sm font-medium text-zinc-800">
                Tax amount
              </label>
              <input
                id="taxAmount"
                inputMode="decimal"
                value={taxAmount}
                onChange={(e) => {
                  setTaxAmount(e.target.value);
                  queueEdit("taxAmount", parseMoneyInput(e.target.value));
                }}
                className={fieldClasses(false)}
              />
            </div>

            <div>
              <label htmlFor="totalAmount" className="mb-1 block text-sm font-medium text-zinc-800">
                Total amount
              </label>
              <input
                id="totalAmount"
                inputMode="decimal"
                value={totalAmount}
                onChange={(e) => {
                  setTotalAmount(e.target.value);
                  queueEdit("totalAmount", parseMoneyInput(e.target.value));
                }}
                aria-describedby="totalAmount-conf"
                className={fieldClasses(isLowConfidence(extraction, "totalAmount"))}
              />
              <p
                id="totalAmount-conf"
                className={`mt-1 text-xs ${
                  isLowConfidence(extraction, "totalAmount")
                    ? "font-medium text-amber-800"
                    : "text-zinc-500"
                }`}
              >
                {isLowConfidence(extraction, "totalAmount") ? "Low confidence: " : ""}
                {confidenceLabel(extraction, "totalAmount")}
              </p>
            </div>
          </div>

          {saveError && (
            <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">
              {saveError}
            </div>
          )}

          {Array.isArray(extraction.lineItems) && extraction.lineItems.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-zinc-900">Line items</h3>
              <div className="overflow-x-auto rounded-lg border border-zinc-200">
                <table className="min-w-full divide-y divide-zinc-200 text-left text-xs">
                  <thead className="bg-zinc-50 text-zinc-600">
                    <tr>
                      <th className="px-2 py-2">Description</th>
                      <th className="px-2 py-2 text-right">Qty</th>
                      <th className="px-2 py-2 text-right">Unit price</th>
                      <th className="px-2 py-2 text-right">Discount</th>
                      <th className="px-2 py-2 text-right">Line total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {extraction.lineItems.map((item, i) => (
                      <tr key={i}>
                        <td className="px-2 py-2 text-zinc-800">{item.description || "—"}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{item.quantity ?? 0}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{item.unitPrice ?? 0}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{item.discount ?? 0}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{item.lineTotal ?? 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {extraction.documentNotes && (
            <p className="text-sm text-zinc-700">
              <strong className="font-semibold">Document notes:</strong> {extraction.documentNotes}
            </p>
          )}
        </section>

        <section aria-labelledby="decision-heading" className="space-y-4 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
          <h2 id="decision-heading" className="text-lg font-semibold text-zinc-900">
            Your decision
          </h2>

          {verdict === "BLOCKED" && (
            <div>
              <label htmlFor="overrideReason" className="mb-1 block text-sm font-medium text-zinc-800">
                Override reason (required to approve a BLOCKED invoice)
              </label>
              <textarea
                id="overrideReason"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                rows={2}
                disabled={decided}
                className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={actionBusy || decided || (verdict === "BLOCKED" && !canApproveBlocked)}
              onClick={() => void doAction("approve")}
              className="rounded-lg bg-green-700 px-4 py-2 text-sm font-semibold text-white hover:bg-green-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Approve
            </button>
          </div>

          <div>
            <label htmlFor="rejectReason" className="mb-1 block text-sm font-medium text-zinc-800">
              Rejection reason (required to reject)
            </label>
            <textarea
              id="rejectReason"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              rows={2}
              disabled={decided}
              className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            />
          </div>
          <button
            type="button"
            disabled={actionBusy || decided || rejectReason.trim().length === 0}
            onClick={() => void doAction("reject")}
            className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Reject
          </button>

          {actionError && (
            <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">
              {actionError}
            </div>
          )}

          {decided && (
            <p className="text-sm text-zinc-700">
              This invoice has been <strong>{status}</strong>. Its verdict is {verdict.replace(/_/g, " ")}.
            </p>
          )}
        </section>

        <section aria-labelledby="audit-heading" className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
          <h2 id="audit-heading" className="mb-2 text-lg font-semibold text-zinc-900">
            Audit trail
          </h2>
          <ol className="space-y-2 text-sm text-zinc-800">
            {audit.map((entry) => (
              <li key={entry.id} className="border-l-2 border-zinc-300 pl-3">
                <span className="font-medium">{entry.action}</span>{" "}
                <span className="text-zinc-500">{entry.timestamp}</span>
                {entry.details && (
                  <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words rounded bg-zinc-50 p-2 text-xs text-zinc-700">
                    {JSON.stringify(entry.details, null, 2)}
                  </pre>
                )}
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}
