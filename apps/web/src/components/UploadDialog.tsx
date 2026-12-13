"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, formatBytes, type DocSummary } from "@/lib/api";
import { Modal } from "./ui";

const ACCEPT = ".pdf,.docx,.txt,.md,.markdown";
const MAX_MB = 30;

function stem(name: string) {
  return name
    .toLowerCase()
    .replace(/\.[^.]+$/, "")
    .replace(/[\s_\-.()]+/g, " ")
    .replace(/\b(v|ver|version|rev)\s*\d+\b/g, "")
    .replace(/\b(final|draft|copy|latest|updated|new)\b/g, "")
    .replace(/\b\d{4}[ -]?\d{2}[ -]?\d{2}\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Upload a file as a new document, or as a new version of an existing one.
 * If the filename looks like an existing document, we suggest "new version"
 * so the old text stops being used for answers.
 */
export function UploadDialog({
  open,
  onClose,
  docs,
  forDocument,
  onUploaded,
}: {
  open: boolean;
  onClose: () => void;
  docs: DocSummary[];
  forDocument?: DocSummary | null;
  onUploaded: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [target, setTarget] = useState<string>("new");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setFile(null);
      setError(null);
      setBusy(false);
      setTarget(forDocument ? forDocument.id : "new");
    }
  }, [open, forDocument]);

  const suggestion = useMemo(() => {
    if (!file || forDocument) return null;
    const s = stem(file.name);
    if (!s) return null;
    return docs.find((d) => stem(d.filename) === s || stem(d.title) === s) ?? null;
  }, [file, docs, forDocument]);

  useEffect(() => {
    if (suggestion) setTarget(suggestion.id);
  }, [suggestion]);

  function pick(f: File | undefined | null) {
    setError(null);
    if (!f) return;
    if (f.size > MAX_MB * 1024 * 1024) {
      setError(`That file is ${formatBytes(f.size)}. The limit is ${MAX_MB} MB.`);
      return;
    }
    setFile(f);
  }

  async function submit() {
    if (!file) return;
    setBusy(true);
    setError(null);
    const fd = new FormData();
    fd.append("file", file);
    if (target !== "new") fd.append("documentId", target);
    try {
      await api.post("/documents", fd);
      onUploaded();
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Upload failed.");
      setBusy(false);
    }
  }

  const targetDoc = docs.find((d) => d.id === target);

  return (
    <Modal open={open} onClose={onClose} title={forDocument ? `Upload a new version of “${forDocument.title}”` : "Upload a document"}>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          pick(e.dataTransfer.files?.[0]);
        }}
        onClick={() => input.current?.click()}
        className={`cursor-pointer rounded-lg border-2 border-dashed px-4 py-8 text-center text-sm transition ${
          drag ? "border-accent-600 bg-accent-50" : "border-stone-300 hover:border-stone-400"
        }`}
      >
        <input ref={input} type="file" accept={ACCEPT} className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
        {file ? (
          <>
            <div className="font-medium">{file.name}</div>
            <div className="text-stone-500">{formatBytes(file.size)} · click to choose another</div>
          </>
        ) : (
          <>
            <div className="font-medium">Drop a file here or click to choose</div>
            <div className="mt-1 text-stone-500">PDF, Word (.docx), text or Markdown · up to {MAX_MB} MB</div>
          </>
        )}
      </div>

      {file && !forDocument && docs.length > 0 && (
        <fieldset className="mt-4 space-y-2 text-sm">
          <legend className="mb-1 font-medium">Is this a new document, or a newer version of one you already have?</legend>
          {suggestion && (
            <p className="rounded-md bg-accent-50 px-3 py-2 text-accent-800">
              This looks like a newer version of “{suggestion.title}”. Uploading it as a new version means answers will only use the new file.
            </p>
          )}
          <label className="flex items-center gap-2">
            <input type="radio" name="target" checked={target === "new"} onChange={() => setTarget("new")} />
            New document
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="target" checked={target !== "new"} onChange={() => setTarget(suggestion?.id ?? docs[0]!.id)} />
            New version of
            <select
              className="min-w-0 flex-1 rounded-md border border-stone-300 px-2 py-1"
              value={target === "new" ? "" : target}
              onChange={(e) => setTarget(e.target.value)}
              disabled={target === "new"}
            >
              {target === "new" && <option value="">choose a document</option>}
              {docs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title} (v{d.version_no})
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      )}

      {target !== "new" && targetDoc && (
        <p className="mt-3 text-xs text-stone-600">
          Version {targetDoc.version_no + 1} will replace version {targetDoc.version_no} for answers as soon as you upload. Earlier versions stay in the
          document&apos;s history until you delete them.
        </p>
      )}

      {error && (
        <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      <div className="mt-5 flex justify-end gap-2">
        <button onClick={onClose} className="rounded-md px-3 py-2 text-sm text-stone-700 hover:bg-stone-100">
          Cancel
        </button>
        <button
          onClick={submit}
          disabled={!file || busy}
          className="rounded-md bg-accent-700 px-4 py-2 text-sm font-medium text-white hover:bg-accent-800 disabled:opacity-50"
        >
          {busy ? "Uploading…" : target === "new" ? "Upload" : "Upload new version"}
        </button>
      </div>
    </Modal>
  );
}
