"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ConversationSummary, type DocSummary, type User } from "./api";

/** The document list, refreshed every 2s while anything is still processing. */
export function useDocuments() {
  const [docs, setDocs] = useState<DocSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const { documents } = await api.get<{ documents: DocSummary[] }>("/documents");
      setDocs(documents);
      setError(null);
      if (timer.current) clearTimeout(timer.current);
      if (documents.some((d) => d.status === "queued" || d.status === "processing")) {
        timer.current = setTimeout(refresh, 2000);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    refresh();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [refresh]);

  return { docs, error, refresh };
}

export function useConversations() {
  const [items, setItems] = useState<ConversationSummary[]>([]);
  const refresh = useCallback(async () => {
    try {
      const { conversations } = await api.get<{ conversations: ConversationSummary[] }>("/conversations");
      setItems(conversations);
    } catch {
      /* shown elsewhere */
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  return { conversations: items, refresh };
}

export function useMe() {
  const [user, setUser] = useState<User | null>(null);
  useEffect(() => {
    api
      .get<{ user: User }>("/me")
      .then((r) => setUser(r.user))
      .catch(() => {
        window.location.href = "/login";
      });
  }, []);
  return user;
}
