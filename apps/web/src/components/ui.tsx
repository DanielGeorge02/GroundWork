"use client";

import { useEffect } from "react";
import type { DocStatus, Flag } from "@/lib/api";

export function Modal({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-stone-900/40 p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h2 className="mb-4 text-lg font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function StatusBadge({ status, progress }: { status: DocStatus; progress?: string | null }) {
  if (status === "ready") return null;
  const styles: Record<DocStatus, string> = {
    queued: "bg-stone-100 text-stone-600",
    processing: "bg-sky-50 text-sky-700",
    ready: "",
    failed: "bg-red-50 text-red-700",
  };
  const label = status === "queued" ? "Queued" : status === "processing" ? progress || "Processing" : "Failed";
  return (
    <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${styles[status]}`}>
      {(status === "processing" || status === "queued") && <Spinner className="h-3 w-3" />}
      {label}
    </span>
  );
}

export function Spinner({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

const WARN_KINDS = new Set(["scanned", "no_text_pages", "possible_instructions", "hidden_text"]);

export function hasWarnings(flags: Flag[]) {
  return flags.some((f) => WARN_KINDS.has(f.kind));
}

export function FlagList({ flags }: { flags: Flag[] }) {
  if (!flags.length) return null;
  return (
    <ul className="space-y-2">
      {flags.map((f, i) => (
        <li
          key={i}
          className={`rounded-md px-3 py-2 text-sm ${WARN_KINDS.has(f.kind) ? "bg-amber-50 text-amber-900" : "bg-stone-100 text-stone-700"}`}
        >
          {f.message}
          {f.pages && f.pages.length > 0 && (
            <span className="text-stone-600">
              {" "}
              (page{f.pages.length > 1 ? "s" : ""} {f.pages.slice(0, 12).join(", ")}
              {f.pages.length > 12 ? ", …" : ""})
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function WarningIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={className} fill="currentColor" aria-hidden>
      <path
        fillRule="evenodd"
        d="M8.5 2.9a1.7 1.7 0 0 1 3 0l6.3 11.3a1.7 1.7 0 0 1-1.5 2.5H3.7a1.7 1.7 0 0 1-1.5-2.5L8.5 2.9ZM10 7a.8.8 0 0 0-.8.8v3.4a.8.8 0 0 0 1.6 0V7.8A.8.8 0 0 0 10 7Zm0 8a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
        clipRule="evenodd"
      />
    </svg>
  );
}
