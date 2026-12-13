"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { UploadDialog } from "@/components/UploadDialog";
import { FlagList, Modal, Spinner, StatusBadge } from "@/components/ui";
import { api, ApiError, fileUrl, formatBytes, type DocDetail, type DocSummary } from "@/lib/api";

export default function DocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const [doc, setDoc] = useState<DocDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const { document } = await api.get<{ document: DocDetail }>(`/documents/${id}`);
      setDoc(document);
      setTitle(document.title);
      if (timer.current) clearTimeout(timer.current);
      if (document.versions.some((v) => v.status === "queued" || v.status === "processing")) timer.current = setTimeout(load, 2000);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't load this document.");
    }
  }, [id]);

  useEffect(() => {
    load();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);

  if (error) {
    return (
      <Shell>
        <p className="rounded-md bg-stone-100 px-4 py-3 text-stone-700">{error}</p>
      </Shell>
    );
  }
  if (!doc) {
    return (
      <Shell>
        <div className="flex items-center gap-2 text-stone-500">
          <Spinner /> Loading…
        </div>
      </Shell>
    );
  }

  const current = doc.versions.find((v) => v.is_current)!;
  const older = doc.versions.filter((v) => !v.is_current);
  const asSummary = {
    id: doc.id,
    title: doc.title,
    version_no: current.version_no,
    filename: current.filename,
  } as DocSummary;

  async function saveTitle() {
    if (!title.trim() || title === doc!.title) return setEditing(false);
    await api.patch(`/documents/${id}`, { title: title.trim() }).catch(() => {});
    setEditing(false);
    load();
  }

  async function deleteDoc() {
    setBusy(true);
    try {
      await api.del(`/documents/${id}`);
      router.replace("/app");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't delete the document.");
      setBusy(false);
    }
  }

  async function deleteVersion(versionId: string, n: number) {
    if (!confirm(`Delete version ${n}? Its file is removed and any answers that used it are erased. This can't be undone.`)) return;
    await api.del(`/documents/${id}/versions/${versionId}`).catch((e) => alert((e as Error).message));
    load();
  }

  const o = current.overview;

  return (
    <Shell>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          {editing ? (
            <input
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={saveTitle}
              onKeyDown={(e) => e.key === "Enter" && saveTitle()}
              className="w-full rounded-md border border-stone-300 px-2 py-1 text-2xl font-semibold"
            />
          ) : (
            <h1 className="text-2xl font-semibold tracking-tight">
              {doc.title}{" "}
              <button onClick={() => setEditing(true)} className="align-middle text-sm font-normal text-stone-500 hover:underline">
                Rename
              </button>
            </h1>
          )}
          <p className="mt-1 text-sm text-stone-600">
            Version {current.version_no} · {current.filename} · {formatBytes(current.size_bytes)}
            {current.page_count ? ` · ${current.page_count} pages` : ""}
            {current.status === "ready" ? ` · ${current.passage_count} searchable passages` : ""}
          </p>
          <div className="mt-2">
            <StatusBadge status={current.status} progress={current.progress} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {current.status === "ready" && (
            <Link href={`/app?doc=${doc.id}`} className="rounded-md bg-accent-700 px-3 py-2 text-sm font-medium text-white hover:bg-accent-800">
              Ask about this document
            </Link>
          )}
          <a
            href={fileUrl(doc.id, current.id)}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-md border border-stone-300 bg-white px-3 py-2 text-sm hover:bg-stone-50"
          >
            Open file
          </a>
          <button onClick={() => setUploadOpen(true)} className="rounded-md border border-stone-300 bg-white px-3 py-2 text-sm hover:bg-stone-50">
            Upload new version
          </button>
          <button onClick={() => setConfirmDelete(true)} className="rounded-md border border-red-200 bg-white px-3 py-2 text-sm text-red-700 hover:bg-red-50">
            Delete
          </button>
        </div>
      </div>

      {current.status === "failed" && <p className="mt-6 rounded-md bg-red-50 px-4 py-3 text-sm text-red-800">{current.error}</p>}

      {current.flags.length > 0 && (
        <section className="mt-6">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500">Things to know about this file</h2>
          <FlagList flags={current.flags} />
        </section>
      )}

      {o && (
        <section className="mt-8 rounded-xl border border-stone-200 bg-white p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-semibold">What&apos;s in this document</h2>
            <span className="text-xs text-stone-500">AI-generated overview, not verified. Ask a question to get answers with quotes.</span>
          </div>
          <p className="mt-1 text-sm font-medium text-stone-600">{o.document_type}</p>
          <p className="mt-3 leading-relaxed">{o.summary}</p>
          {o.key_points.length > 0 && (
            <ul className="mt-4 list-disc space-y-1 pl-5 text-sm leading-relaxed">
              {o.key_points.map((k, i) => (
                <li key={i}>
                  {k.point}
                  {k.page ? <span className="text-stone-500"> (p. {k.page})</span> : null}
                </li>
              ))}
            </ul>
          )}
          {o.suggested_questions.length > 0 && current.status === "ready" && (
            <div className="mt-5">
              <div className="mb-2 text-xs font-medium uppercase tracking-wide text-stone-500">Questions you could ask</div>
              <div className="flex flex-wrap gap-2">
                {o.suggested_questions.map((q) => (
                  <Link
                    key={q}
                    href={`/app?doc=${doc.id}&q=${encodeURIComponent(q)}`}
                    className="rounded-full border border-accent-100 bg-accent-50 px-3 py-1 text-sm text-accent-800 hover:border-accent-600"
                  >
                    {q}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {older.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500">Earlier versions</h2>
          <p className="mb-3 text-sm text-stone-600">These are kept for reference only. They are never used to answer questions.</p>
          <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white">
            {older.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
                <span className="font-medium">Version {v.version_no}</span>
                <span className="text-stone-600">{v.filename}</span>
                <span className="text-stone-500">uploaded {new Date(v.created_at).toLocaleDateString()}</span>
                <span className="ml-auto flex gap-3">
                  <a href={fileUrl(doc.id, v.id)} target="_blank" rel="noopener noreferrer" className="text-accent-700 hover:underline">
                    Open
                  </a>
                  <button onClick={() => deleteVersion(v.id, v.version_no)} className="text-red-700 hover:underline">
                    Delete
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <UploadDialog open={uploadOpen} onClose={() => setUploadOpen(false)} docs={[asSummary]} forDocument={asSummary} onUploaded={load} />

      <Modal open={confirmDelete} onClose={() => setConfirmDelete(false)} title={`Delete “${doc.title}”?`}>
        <p className="text-sm text-stone-700">This permanently deletes:</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-stone-700">
          <li>
            {doc.versions.length > 1 ? `all ${doc.versions.length} versions of the file` : "the uploaded file"} and its search index;
          </li>
          <li>the content of any answers that quoted it (the questions you asked stay, the answers are erased).</li>
        </ul>
        <p className="mt-3 text-sm text-stone-700">This can&apos;t be undone.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={() => setConfirmDelete(false)} className="rounded-md px-3 py-2 text-sm hover:bg-stone-100">
            Cancel
          </button>
          <button onClick={deleteDoc} disabled={busy} className="rounded-md bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50">
            {busy ? "Deleting…" : "Delete permanently"}
          </button>
        </div>
      </Modal>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-full">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto max-w-4xl px-6 py-3">
          <Link href="/app" className="text-sm text-accent-700 hover:underline">
            ← Back to documents and chat
          </Link>
        </div>
      </header>
      <div className="mx-auto max-w-4xl px-6 py-8">{children}</div>
    </div>
  );
}
