"use client";

import { useEffect, useRef, useState } from "react";

type Props = {
  id: string;
  fileName: string;
  mimeType: string;
};

/**
 * Shows the uploaded original next to the extracted fields.
 * Images are shown directly; PDFs are rendered page-by-page to canvases with
 * pdf.js (served from our own /api/invoices/[id]/file), so the document is
 * visible inline instead of relying on the browser's embedded PDF viewer.
 */
export default function DocumentPreview({ id, fileName, mimeType }: Props) {
  const isPdf = mimeType === "application/pdf";
  const canvasesRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(isPdf);
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState<number | null>(null);

  useEffect(() => {
    if (!isPdf) return;
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | null = null;

    (async () => {
      setLoading(true);
      setError(null);
      setPageCount(null);
      try {
        const res = await fetch(`/api/invoices/${id}/file`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.arrayBuffer();
        const pdfjs = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
        const loadingTask = pdfjs.getDocument({ data });
        task = loadingTask;
        const loaded = await loadingTask.promise;
        if (cancelled) return;
        setPageCount(loaded.numPages);

        const host = canvasesRef.current;
        if (!host) return;
        host.innerHTML = "";

        const outputScale = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
        for (let n = 1; n <= loaded.numPages; n++) {
          const page = await loaded.getPage(n);
          if (cancelled) return;
          // Fit the page to the width of the preview pane (CSS width: 100%).
          const base = page.getViewport({ scale: 1 });
          const paneWidth = Math.max(host.clientWidth - 24, 280);
          const viewport = page.getViewport({ scale: paneWidth / base.width });
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width * outputScale);
          canvas.height = Math.floor(viewport.height * outputScale);
          canvas.style.width = "100%";
          canvas.style.height = "auto";
          canvas.className =
            "mb-3 block rounded-md border border-zinc-200 bg-white shadow-sm last:mb-0";
          canvas.setAttribute("role", "img");
          canvas.setAttribute("aria-label", `Page ${n} of ${fileName}`);
          host.appendChild(canvas);
          await page.render({
            canvas,
            viewport,
            transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined,
          }).promise;
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (task) void task.destroy().catch(() => undefined);
    };
  }, [id, isPdf, fileName]);

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-zinc-100">
      {isPdf ? (
        <div className="max-h-[70vh] overflow-y-auto p-3">
          {loading && (
            <p className="p-4 text-sm text-zinc-700">Rendering document…</p>
          )}
          {error && (
            <p role="alert" className="p-4 text-sm text-red-800">
              Could not render the PDF preview ({error}).{" "}
              <a
                href={`/api/invoices/${id}/file`}
                target="_blank"
                rel="noreferrer"
                className="font-medium underline"
              >
                Open the file in a new tab
              </a>
              .
            </p>
          )}
          <div ref={canvasesRef} />
          {!loading && !error && pageCount !== null && (
            <p className="sr-only">
              {fileName}: {pageCount} page{pageCount === 1 ? "" : "s"}.
            </p>
          )}
        </div>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`/api/invoices/${id}/file`}
          alt={`Uploaded invoice ${fileName}`}
          className="mx-auto block max-h-[70vh] w-auto max-w-full bg-white object-contain"
        />
      )}
    </div>
  );
}
