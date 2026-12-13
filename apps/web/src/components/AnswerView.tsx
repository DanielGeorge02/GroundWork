"use client";

import { pagesLabel, type Answer } from "@/lib/api";
import { WarningIcon } from "./ui";

/** Anything that points at a passage: a citation (with its verified quote) or a "closest passage". */
export interface SourceRef {
  chunkId: string;
  documentId: string;
  versionId: string;
  title: string;
  versionNo: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  quote?: string;
  n?: number;
}

const STATUS: Record<Answer["status"], { label: string; cls: string }> = {
  answered: { label: "Answered from your documents", cls: "bg-emerald-50 text-emerald-800 ring-emerald-200" },
  partial: { label: "Partly answered", cls: "bg-amber-50 text-amber-900 ring-amber-200" },
  not_found: { label: "Not found in your documents", cls: "bg-stone-100 text-stone-700 ring-stone-200" },
};

export function AnswerView({
  answer,
  redacted,
  onOpenSource,
  activeChunk,
}: {
  answer: Answer | null;
  redacted: boolean;
  onOpenSource: (s: SourceRef) => void;
  activeChunk?: string | null;
}) {
  if (redacted || !answer) {
    return (
      <div className="rounded-lg border border-dashed border-stone-300 px-4 py-3 text-sm text-stone-500">
        This answer was removed because a document it was based on has been deleted.
      </div>
    );
  }
  const byN = new Map(answer.citations.map((c) => [c.n, c]));
  const superseded = answer.citations.filter((c) => c.sourceState === "superseded");
  const s = STATUS[answer.status];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${s.cls}`}>{s.label}</span>
        {answer.standaloneQuestion && <span className="text-xs text-stone-500">Searched for: “{answer.standaloneQuestion}”</span>}
      </div>

      {superseded.length > 0 && (
        <div className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <WarningIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            This answer used a version of “{superseded[0]!.title}” that has since been replaced
            {superseded[0]!.latestVersion ? ` (now v${superseded[0]!.latestVersion})` : ""}. Ask again to get an answer from the current version.
          </span>
        </div>
      )}

      {answer.statements.length > 0 && (
        <div className="space-y-2 leading-relaxed">
          {answer.statements.map((st, i) => (
            <p key={i}>
              {st.text}
              {st.cites.map((n) => {
                const c = byN.get(n);
                if (!c) return null;
                return (
                  <button
                    key={n}
                    onClick={() => onOpenSource(c)}
                    title={`${c.title}${pagesLabel(c.pageStart, c.pageEnd) ? `, ${pagesLabel(c.pageStart, c.pageEnd)}` : ""}`}
                    className={`ml-1 inline-grid h-5 min-w-5 -translate-y-0.5 place-items-center rounded px-1 align-middle text-[11px] font-semibold ${
                      activeChunk === c.chunkId ? "bg-accent-700 text-white" : "bg-accent-100 text-accent-800 hover:bg-accent-600 hover:text-white"
                    }`}
                  >
                    {n}
                  </button>
                );
              })}
            </p>
          ))}
        </div>
      )}

      {answer.conflicts && (
        <div className="flex gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <WarningIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <strong className="font-semibold">Your documents disagree.</strong> {answer.conflicts}
          </span>
        </div>
      )}

      {answer.missing && (
        <p className="text-sm text-stone-600">
          {answer.status === "not_found" ? "" : <strong className="font-medium">Not covered: </strong>}
          {answer.missing}
        </p>
      )}

      {answer.withheld > 0 && (
        <p className="text-xs text-stone-500">
          {answer.withheld} statement{answer.withheld > 1 ? "s were" : " was"} left out because {answer.withheld > 1 ? "they" : "it"} couldn&apos;t be
          matched word-for-word to your documents.
        </p>
      )}

      {answer.citations.length > 0 && (
        <div className="border-t border-stone-200 pt-3">
          <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">Sources</div>
          <ol className="space-y-1.5">
            {answer.citations.map((c) => (
              <li key={c.n}>
                <button
                  onClick={() => onOpenSource(c)}
                  className={`group flex w-full gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-stone-100 ${activeChunk === c.chunkId ? "bg-stone-100" : ""}`}
                >
                  <span className="mt-0.5 grid h-5 min-w-5 place-items-center rounded bg-accent-100 px-1 text-[11px] font-semibold text-accent-800">{c.n}</span>
                  <span className="min-w-0">
                    <span className="font-medium">{c.title}</span>
                    <span className="text-stone-500">
                      {" "}
                      · v{c.versionNo}
                      {pagesLabel(c.pageStart, c.pageEnd) ? ` · ${pagesLabel(c.pageStart, c.pageEnd)}` : ""}
                    </span>
                    {c.sourceState === "superseded" && <span className="ml-1 rounded bg-amber-100 px-1 text-[11px] text-amber-900">replaced</span>}
                    <span className="block truncate text-stone-600">“{c.quote}”</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}

      {answer.related.length > 0 && (
        <div className="border-t border-stone-200 pt-3">
          <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-stone-500">Closest passages, in case they help</div>
          <ul className="space-y-1.5">
            {answer.related.map((r) => (
              <li key={r.chunkId}>
                <button onClick={() => onOpenSource(r)} className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-stone-100">
                  <span className="font-medium">{r.title}</span>
                  <span className="text-stone-500">{pagesLabel(r.pageStart, r.pageEnd) ? ` · ${pagesLabel(r.pageStart, r.pageEnd)}` : ""}</span>
                  <span className="block truncate text-stone-600">{r.snippet}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
