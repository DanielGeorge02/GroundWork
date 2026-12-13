"use client";

import Link from "next/link";
import { useState } from "react";
import { api, ApiError, type ConversationSummary, type DocSummary, type User } from "@/lib/api";
import { Logo } from "./AuthForm";
import { hasWarnings, Modal, Spinner, StatusBadge, WarningIcon } from "./ui";

export function Sidebar({
  user,
  docs,
  conversations,
  activeConversation,
  onUpload,
  onSelectConversation,
  onNewChat,
  onDeleteConversation,
}: {
  user: User | null;
  docs: DocSummary[] | null;
  conversations: ConversationSummary[];
  activeConversation: string | null;
  onUpload: () => void;
  onSelectConversation: (id: string) => void;
  onNewChat: () => void;
  onDeleteConversation: (id: string) => void;
}) {
  return (
    <nav className="flex h-full flex-col border-r border-stone-200 bg-white">
      <div className="flex items-center justify-between px-4 py-4">
        <Link href="/app">
          <Logo small />
        </Link>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-4">
        <div className="flex items-center justify-between px-2 pb-1 pt-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Documents</h2>
          <button onClick={onUpload} className="rounded-md bg-accent-700 px-2 py-1 text-xs font-medium text-white hover:bg-accent-800">
            + Upload
          </button>
        </div>
        {docs === null ? (
          <div className="flex items-center gap-2 px-2 py-2 text-sm text-stone-500">
            <Spinner /> Loading
          </div>
        ) : docs.length === 0 ? (
          <p className="px-2 py-2 text-sm text-stone-500">No documents yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {docs.map((d) => (
              <li key={d.id}>
                <Link href={`/documents/${d.id}`} className="block rounded-md px-2 py-1.5 hover:bg-stone-100">
                  <div className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-sm">{d.title}</span>
                    {hasWarnings(d.flags) && d.status === "ready" && (
                      <span title="This document has warnings" className="text-amber-600">
                        <WarningIcon className="h-3.5 w-3.5" />
                      </span>
                    )}
                    {d.version_count > 1 && <span className="text-[11px] text-stone-500">v{d.version_no}</span>}
                  </div>
                  {d.status !== "ready" && (
                    <div className="mt-0.5">
                      <StatusBadge status={d.status} progress={d.progress} />
                    </div>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-5 flex items-center justify-between px-2 pb-1">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-500">Chats</h2>
          <button onClick={onNewChat} className="rounded-md px-2 py-1 text-xs font-medium text-accent-700 hover:bg-accent-50">
            New chat
          </button>
        </div>
        {conversations.length === 0 ? (
          <p className="px-2 py-1 text-sm text-stone-500">Your questions will appear here.</p>
        ) : (
          <ul className="space-y-0.5">
            {conversations.map((c) => (
              <li key={c.id} className="group relative">
                <button
                  onClick={() => onSelectConversation(c.id)}
                  className={`block w-full truncate rounded-md py-1.5 pl-2 pr-7 text-left text-sm hover:bg-stone-100 ${
                    activeConversation === c.id ? "bg-stone-100 font-medium" : ""
                  }`}
                >
                  {c.title}
                </button>
                <button
                  onClick={() => {
                    if (confirm("Delete this chat? This can't be undone.")) onDeleteConversation(c.id);
                  }}
                  className="absolute right-1 top-1 hidden rounded p-1 text-stone-400 hover:bg-stone-200 hover:text-stone-700 group-hover:block"
                  aria-label={`Delete chat ${c.title}`}
                >
                  <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="currentColor" aria-hidden>
                    <path d="M6.3 5.3a1 1 0 0 0-1.4 1.4L8.6 10l-3.7 3.3a1 1 0 1 0 1.4 1.4L10 11.4l3.3 3.3a1 1 0 0 0 1.4-1.4L11.4 10l3.3-3.3a1 1 0 0 0-1.4-1.4L10 8.6 6.3 5.3Z" />
                  </svg>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <AccountMenu user={user} />
    </nav>
  );
}

function AccountMenu({ user }: { user: User | null }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function logout() {
    await api.post("/auth/logout").catch(() => {});
    window.location.href = "/login";
  }

  async function deleteAccount() {
    setBusy(true);
    setError(null);
    try {
      await api.del("/me", { password });
      window.location.href = "/signup";
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't delete the account.");
      setBusy(false);
    }
  }

  return (
    <div className="border-t border-stone-200 px-4 py-3 text-sm">
      <div className="truncate text-stone-700" title={user?.email}>
        {user?.email ?? "…"}
      </div>
      <div className="mt-1 flex gap-3 text-xs">
        <button onClick={logout} className="text-stone-600 hover:text-stone-900 hover:underline">
          Sign out
        </button>
        <button onClick={() => setOpen(true)} className="text-red-700 hover:underline">
          Delete account
        </button>
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Delete your account?">
        <p className="text-sm text-stone-700">
          This permanently deletes your account, every document and version you uploaded, their search index, and all your chats. It can&apos;t be
          undone.
        </p>
        <label className="mt-4 block text-sm">
          <span className="font-medium">Enter your password to confirm</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2"
            autoComplete="current-password"
          />
        </label>
        {error && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={() => setOpen(false)} className="rounded-md px-3 py-2 text-sm hover:bg-stone-100">
            Cancel
          </button>
          <button
            onClick={deleteAccount}
            disabled={!password || busy}
            className="rounded-md bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"
          >
            {busy ? "Deleting…" : "Delete everything"}
          </button>
        </div>
      </Modal>
    </div>
  );
}
