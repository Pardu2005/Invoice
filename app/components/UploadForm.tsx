"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

const MAX_BYTES = 4 * 1024 * 1024;
const ALLOWED = ["application/pdf", "image/png", "image/jpeg"];

export default function UploadForm() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string>("");
  const [fileName, setFileName] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    if (!ALLOWED.includes(file.type)) {
      setError(
        `Unsupported file type "${file.type || "unknown"}". Please upload a PDF, PNG or JPG file.`
      );
      return;
    }
    if (file.size > MAX_BYTES) {
      setError(
        `File is too large (${(file.size / (1024 * 1024)).toFixed(2)} MB). The maximum upload size is 4 MB.`
      );
      return;
    }
    if (file.size === 0) {
      setError("The selected file is empty.");
      return;
    }

    setFileName(file.name);
    setBusy(true);
    setStatus("Uploading…");

    const form = new FormData();
    form.append("file", file);

    const started = Date.now();
    const ticker = setInterval(() => {
      const secs = Math.round((Date.now() - started) / 1000);
      setStatus(
        `Extracting — this can take up to a minute (or a couple of minutes on a slow day)… ${secs}s`
      );
    }, 1000);

    try {
      const res = await fetch("/api/invoices", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || `Upload failed (HTTP ${res.status}).`);
        return;
      }
      router.push(`/invoices/${data.id}`);
    } catch (err) {
      setError(
        `Network error while uploading: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      clearInterval(ticker);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div
        role="button"
        tabIndex={0}
        aria-label="Upload invoice: drag and drop a PDF, PNG or JPG, or press Enter to choose a file"
        onClick={() => !busy && inputRef.current?.click()}
        onKeyDown={(e) => {
          if (!busy && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (busy) return;
          const file = e.dataTransfer.files?.[0];
          if (file) void upload(file);
        }}
        className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
          dragging ? "border-blue-600 bg-blue-50" : "border-zinc-400 bg-white"
        } ${busy ? "opacity-60" : "cursor-pointer hover:border-blue-500"}`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
          className="sr-only"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
        <p className="text-lg font-medium text-zinc-900">
          {busy ? "Working…" : "Drop an invoice here, or click to choose a file"}
        </p>
        <p className="mt-1 text-sm text-zinc-600">
          PDF, PNG or JPG · maximum 4 MB
        </p>
        {fileName && <p className="mt-2 text-sm text-zinc-700">Selected: {fileName}</p>}
      </div>

      <div aria-live="polite" role="status" className="min-h-6 text-sm text-zinc-700">
        {busy ? status : ""}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          <strong className="font-semibold">Upload failed: </strong>
          {error}
        </div>
      )}
    </div>
  );
}
