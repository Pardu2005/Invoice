import React from "react";

const STYLES: Record<string, string> = {
  BLOCKED: "border-red-400 bg-red-100 text-red-900",
  NEEDS_REVIEW: "border-amber-400 bg-amber-100 text-amber-900",
  SAFE_TO_APPROVE: "border-green-400 bg-green-100 text-green-900",
  pending: "border-zinc-300 bg-zinc-100 text-zinc-800",
};

const ICONS: Record<string, string> = {
  BLOCKED: "⛔",
  NEEDS_REVIEW: "⚠️",
  SAFE_TO_APPROVE: "✅",
  pending: "⏳",
};

export function VerdictBadge({
  verdict,
  size = "md",
}: {
  verdict: string;
  size?: "sm" | "md" | "lg";
}) {
  const style = STYLES[verdict] || STYLES.pending;
  const icon = ICONS[verdict] || ICONS.pending;
  const sizing =
    size === "lg"
      ? "px-4 py-3 text-lg"
      : size === "sm"
        ? "px-2 py-0.5 text-xs"
        : "px-3 py-1 text-sm";
  const label = verdict.replace(/_/g, " ");
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border font-semibold ${style} ${sizing}`}
    >
      <span aria-hidden="true">{icon}</span>
      <span>{label}</span>
    </span>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    approved: "border-green-300 bg-green-50 text-green-800",
    rejected: "border-red-300 bg-red-50 text-red-800",
    blocked: "border-red-300 bg-red-50 text-red-800",
    extraction_failed: "border-amber-300 bg-amber-50 text-amber-900",
    pending: "border-zinc-300 bg-zinc-50 text-zinc-700",
  };
  return (
    <span
      className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${
        styles[status] || styles.pending
      }`}
    >
      {status.replace(/_/g, " ")}
    </span>
  );
}

export default VerdictBadge;
