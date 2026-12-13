"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, fileUrl, pagesLabel, type Chunk } from "@/lib/api";
import type { SourceRef } from "./AnswerView";
import { Spinner } from "./ui";

/** Locate the quote inside the passage, tolerating whitespace and table separators. */
function findQuote(content: string, quote: string): [number, number] | null {
  const first = quote.split(/\.\.\.|…/)[0]?.trim();
  if (!first) return null;
  const words = first
    .replace(/[|]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['’‘]/g, "['’‘]").replace(/["“”]/g, '["“”]'));
  if (!words.length) return null;
  const re = new RegExp(words.join("[\\s|]+"), "i");
  const m = re.exec(content);
  if (!m) return null;
  let end = m.index + m[0].length;
  // Extend through the remaining "..." fragments, if any.
  const rest = quote.split(/\.\.\.|…/).slice(1);
  for (const frag of rest) {
    const r = findQuote(content.slice(end), frag);
    if (r) end += r[1];
  }
  return [m.index, end];
}

export function SourcePanel({ source, onClose }: { source: SourceRef; onClose: () => void }) {
  const [chunk, setChunk] = useState<Chunk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const markRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setChunk(null);
    setError(null);
    api
      .get<{ chunk: Chunk }>(`/chunks/${source.chunkId}`)
      .then((r) => setChunk(r.chunk))
      .catch((e) => setError(e instanceof ApiError ? e.message : "Couldn't load this passage."));
  }, [source.chunkId]);

  useEffect(() => {
    markRef.current?.scrollIntoView({ block: "center" });
  }, [chunk]);

  const range = useMemo(() => (chunk && source.quote ? findQuote(chunk.content, source.quote) : null), [chunk, source.quote]);
  const pages = pagesLabel(source.pageStart, source.pageEnd);

  return (
    <aside className="flex h-full flex-col border-l border-stone-200 bg-white">
      <div className="flex items-start justify-between gap-2 border-b border-stone-200 px-4 py-3">
        <div className="min-w-0">
          <div className="text-xs font-medium uppercase tracking-wide text-stone-500">Source{source.n ? ` ${source.n}` : ""}</div>
          <div className="truncate font-semibold">{source.title}</div>
          <div className="text-sm text-stone-600">
            Version {source.versionNo}
            {pages ? ` · ${pages}` : ""}
            {source.heading ? ` · ${source.heading}` : ""}
          </div>
        </div>
        <button onClick={onClose} className="rounded p-1 text-stone-500 hover:bg-stone-100" aria-label="Close source">
          <svg viewBox="0 0 20 20" className="h-5 w-5" fill="currentColor" aria-hidden>
            <path d="M6.3 5.3a1 1 0 0 0-1.4 1.4L8.6 10l-3.7 3.3a1 1 0 1 0 1.4 1.4L10 11.4l3.3 3.3a1 1 0 0 0 1.4-1.4L11.4 10l3.3-3.3a1 1 0 0 0-1.4-1.4L10 8.6 6.3 5.3Z" />
          </svg>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3">
        {source.quote && (
          <blockquote className="mb-4 border-l-4 border-amber-300 bg-amber-50/60 px-3 py-2 text-sm">
            <div className="mb-1 text-xs font-medium text-amber-900">Quoted text (verified against the document)</div>“{source.quote}”
          </blockquote>
        )}
        {error && <p className="rounded-md bg-stone-100 px-3 py-2 text-sm text-stone-700">{error}</p>}
        {!chunk && !error && (
          <div className="flex items-center gap-2 text-sm text-stone-500">
            <Spinner /> Loading passage…
          </div>
        )}
        {chunk && (
          <>
            {!chunk.is_current && (
              <p className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">This passage is from a version that has been replaced.</p>
            )}
            <div className="mb-1 text-xs font-medium uppercase tracking-wide text-stone-500">Full passage</div>
            <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-stone-800">
              {range ? (
                <>
                  {chunk.content.slice(0, range[0])}
                  <mark ref={markRef} className="quote">
                    {chunk.content.slice(range[0], range[1])}
                  </mark>
                  {chunk.content.slice(range[1])}
                </>
              ) : (
                chunk.content
              )}
            </pre>
          </>
        )}
      </div>

      <div className="border-t border-stone-200 px-4 py-3">
        <a
          href={fileUrl(source.documentId, source.versionId, source.pageStart)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-accent-700 hover:underline"
        >
          Open the original{source.pageStart ? ` at page ${source.pageStart}` : ""}
          <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor" aria-hidden>
            <path d="M11 3a1 1 0 1 0 0 2h2.6l-6.3 6.3a1 1 0 1 0 1.4 1.4L15 6.4V9a1 1 0 1 0 2 0V4a1 1 0 0 0-1-1h-5Z" />
            <path d="M5 5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-3a1 1 0 1 0-2 0v3H5V7h3a1 1 0 0 0 0-2H5Z" />
          </svg>
        </a>
      </div>
    </aside>
  );
}
