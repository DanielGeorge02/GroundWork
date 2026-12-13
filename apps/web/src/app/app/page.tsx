"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AnswerView, type SourceRef } from "@/components/AnswerView";
import { Sidebar } from "@/components/Sidebar";
import { SourcePanel } from "@/components/SourcePanel";
import { UploadDialog } from "@/components/UploadDialog";
import { Spinner } from "@/components/ui";
import { api, ApiError, type Message } from "@/lib/api";
import { useConversations, useDocuments, useMe } from "@/lib/hooks";

export default function AppPage() {
  return (
    <Suspense fallback={null}>
      <Workspace />
    </Suspense>
  );
}

function Workspace() {
  const router = useRouter();
  const params = useSearchParams();
  const user = useMe();
  const { docs, refresh: refreshDocs } = useDocuments();
  const { conversations, refresh: refreshConvos } = useConversations();

  const [conversationId, setConversationId] = useState<string | null>(params.get("c"));
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingConvo, setLoadingConvo] = useState(false);
  const [input, setInput] = useState(params.get("q") ?? "");
  const [scope, setScope] = useState<string>(params.get("doc") ?? "all");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<SourceRef | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const loadConversation = useCallback(async (id: string) => {
    setLoadingConvo(true);
    setError(null);
    try {
      const { conversation } = await api.get<{ conversation: { messages: Message[] } }>(`/conversations/${id}`);
      setMessages(conversation.messages);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't load this chat.");
      setMessages([]);
    } finally {
      setLoadingConvo(false);
    }
  }, []);

  useEffect(() => {
    if (conversationId) loadConversation(conversationId);
    else setMessages([]);
  }, [conversationId, loadConversation]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, pending]);

  function selectConversation(id: string | null) {
    setConversationId(id);
    setSource(null);
    router.replace(id ? `/app?c=${id}` : "/app");
  }

  const ready = (docs ?? []).filter((d) => d.status === "ready");
  const processing = (docs ?? []).filter((d) => d.status === "queued" || d.status === "processing");

  async function ask(e?: React.FormEvent) {
    e?.preventDefault();
    const q = input.trim();
    if (!q || pending) return;
    setPending(q);
    setError(null);
    setInput("");
    try {
      const res = await api.post<{ conversationId: string; messages: Message[] }>("/ask", {
        question: q,
        conversationId: conversationId ?? undefined,
        documentIds: scope === "all" ? undefined : [scope],
      });
      setMessages((m) => [...m, ...res.messages]);
      if (res.conversationId !== conversationId) {
        setConversationId(res.conversationId);
        router.replace(`/app?c=${res.conversationId}`);
      }
      refreshConvos();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong.");
      setInput(q);
    } finally {
      setPending(null);
    }
  }

  async function deleteConversation(id: string) {
    await api.del(`/conversations/${id}`).catch(() => {});
    if (id === conversationId) selectConversation(null);
    refreshConvos();
  }

  return (
    <div className="grid h-full" style={{ gridTemplateColumns: source ? "18rem 1fr 26rem" : "18rem 1fr" }}>
      <Sidebar
        user={user}
        docs={docs}
        conversations={conversations}
        activeConversation={conversationId}
        onUpload={() => setUploadOpen(true)}
        onSelectConversation={selectConversation}
        onNewChat={() => selectConversation(null)}
        onDeleteConversation={deleteConversation}
      />

      <main className="flex min-w-0 flex-col">
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-6 py-8">
            {loadingConvo ? (
              <div className="flex items-center gap-2 text-sm text-stone-500">
                <Spinner /> Loading chat…
              </div>
            ) : messages.length === 0 && !pending ? (
              <EmptyState hasDocs={(docs?.length ?? 0) > 0} onUpload={() => setUploadOpen(true)} />
            ) : (
              <div className="space-y-6">
                {messages.map((m) =>
                  m.role === "user" ? (
                    <div key={m.id} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-accent-700 px-4 py-2 text-white">{m.content}</div>
                    </div>
                  ) : (
                    <div key={m.id} className="rounded-xl border border-stone-200 bg-white p-4 shadow-sm">
                      <AnswerView answer={m.answer} redacted={!!m.redacted_at} onOpenSource={setSource} activeChunk={source?.chunkId} />
                    </div>
                  ),
                )}
                {pending && (
                  <>
                    <div className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-accent-700 px-4 py-2 text-white">{pending}</div>
                    </div>
                    <div className="flex items-center gap-2 rounded-xl border border-stone-200 bg-white p-4 text-sm text-stone-600">
                      <Spinner /> Searching your documents and checking every quote against the source…
                    </div>
                  </>
                )}
              </div>
            )}
            <div ref={bottom} />
          </div>
        </div>

        <div className="border-t border-stone-200 bg-white">
          <form onSubmit={ask} className="mx-auto max-w-3xl px-6 py-4">
            {error && (
              <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                {error}
              </p>
            )}
            {processing.length > 0 && (
              <p className="mb-2 text-xs text-stone-500">
                {processing.length} document{processing.length > 1 ? "s are" : " is"} still being processed and won&apos;t be searched until ready.
              </p>
            )}
            <div className="flex items-end gap-2 rounded-xl border border-stone-300 bg-white p-2 focus-within:border-accent-600 focus-within:ring-2 focus-within:ring-accent-100">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    ask();
                  }
                }}
                rows={2}
                maxLength={2000}
                placeholder={ready.length ? "Ask a question about your documents…" : "Upload a document to start asking questions"}
                disabled={!ready.length}
                className="min-h-[2.5rem] flex-1 resize-none border-0 bg-transparent px-2 py-1 text-sm focus:outline-none disabled:cursor-not-allowed"
              />
              <button
                type="submit"
                disabled={!input.trim() || !!pending || !ready.length}
                className="rounded-lg bg-accent-700 px-4 py-2 text-sm font-medium text-white hover:bg-accent-800 disabled:opacity-40"
              >
                Ask
              </button>
            </div>
            <div className="mt-2 flex items-center gap-2 text-xs text-stone-500">
              <label htmlFor="scope">Search in</label>
              <select id="scope" value={scope} onChange={(e) => setScope(e.target.value)} className="rounded border border-stone-300 bg-white px-1.5 py-0.5">
                <option value="all">All documents ({ready.length})</option>
                {ready.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
              <span className="ml-auto hidden sm:inline">Enter to send · Shift+Enter for a new line</span>
            </div>
          </form>
        </div>
      </main>

      {source && <SourcePanel source={source} onClose={() => setSource(null)} />}

      <UploadDialog open={uploadOpen} onClose={() => setUploadOpen(false)} docs={docs ?? []} onUploaded={refreshDocs} />
    </div>
  );
}

function EmptyState({ hasDocs, onUpload }: { hasDocs: boolean; onUpload: () => void }) {
  return (
    <div className="mx-auto max-w-xl pt-10 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">{hasDocs ? "Ask about your documents" : "Start by uploading a document"}</h1>
      <p className="mt-2 text-stone-600">
        {hasDocs
          ? "Ask in plain language. Every statement in an answer links to the exact passage it came from."
          : "Contracts, policies, manuals, reports: PDF, Word, text or Markdown. Long PDFs with tables are fine."}
      </p>
      {!hasDocs && (
        <button onClick={onUpload} className="mt-6 rounded-lg bg-accent-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-accent-800">
          Upload a document
        </button>
      )}
      <ul className="mx-auto mt-10 grid max-w-lg gap-3 text-left text-sm text-stone-700 sm:grid-cols-2">
        <li className="rounded-lg border border-stone-200 bg-white p-3">
          <strong className="block font-medium">Checked before you see it</strong>
          Each claim must quote your document word for word. Anything that can&apos;t be matched is left out.
        </li>
        <li className="rounded-lg border border-stone-200 bg-white p-3">
          <strong className="block font-medium">Says when it doesn&apos;t know</strong>
          If the answer isn&apos;t in your documents, you&apos;re told so, along with the closest passages.
        </li>
        <li className="rounded-lg border border-stone-200 bg-white p-3">
          <strong className="block font-medium">Newest version only</strong>
          Upload a new version and the old text stops being used immediately.
        </li>
        <li className="rounded-lg border border-stone-200 bg-white p-3">
          <strong className="block font-medium">Private, and deletable</strong>
          Only you can see your documents. Deleting one removes it, its index and answers built from it.
        </li>
      </ul>
    </div>
  );
}
