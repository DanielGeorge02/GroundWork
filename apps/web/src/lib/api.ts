export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: {} };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, init);
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.", "network");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && typeof window !== "undefined" && !path.startsWith("/auth") && path !== "/me") {
      window.location.href = "/login";
    }
    throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`, data.code ?? "error");
  }
  return data as T;
}

export const api = {
  get: <T>(p: string) => call<T>("GET", p),
  post: <T>(p: string, b?: unknown) => call<T>("POST", p, b),
  patch: <T>(p: string, b?: unknown) => call<T>("PATCH", p, b),
  del: <T>(p: string, b?: unknown) => call<T>("DELETE", p, b),
};

export interface User {
  id: string;
  email: string;
}

export interface Flag {
  kind: string;
  message: string;
  pages?: number[];
}

export type DocStatus = "queued" | "processing" | "ready" | "failed";

export interface DocSummary {
  id: string;
  title: string;
  updated_at: string;
  version_id: string;
  version_no: number;
  filename: string;
  mime_type: string;
  size_bytes: number;
  status: DocStatus;
  progress: string | null;
  error: string | null;
  page_count: number | null;
  flags: Flag[];
  version_count: number;
}

export interface Overview {
  document_type: string;
  summary: string;
  key_points: { point: string; page: number | null }[];
  suggested_questions: string[];
  instruction_like_text: string | null;
}

export interface Version {
  id: string;
  version_no: number;
  filename: string;
  mime_type: string;
  size_bytes: number;
  status: DocStatus;
  progress: string | null;
  error: string | null;
  page_count: number | null;
  pages_without_text: number[];
  is_current: boolean;
  overview: Overview | null;
  flags: Flag[];
  created_at: string;
  processed_at: string | null;
  passage_count: number;
}

export interface DocDetail {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  versions: Version[];
}

export interface Citation {
  n: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  title: string;
  versionNo: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  quote: string;
  sourceState?: "current" | "superseded" | "deleted";
  latestVersion?: number | null;
}

export interface RelatedPassage {
  chunkId: string;
  documentId: string;
  versionId: string;
  title: string;
  versionNo: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  snippet: string;
}

export interface Answer {
  status: "answered" | "partial" | "not_found";
  statements: { text: string; cites: number[] }[];
  citations: Citation[];
  missing: string | null;
  conflicts: string | null;
  withheld: number;
  related: RelatedPassage[];
  standaloneQuestion?: string;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string | null;
  answer: Answer | null;
  redacted_at: string | null;
  created_at: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  updated_at: string;
}

export interface Chunk {
  id: string;
  document_id: string;
  version_id: string;
  page_start: number | null;
  page_end: number | null;
  heading: string | null;
  content: string;
  title: string;
  version_no: number;
  is_current: boolean;
  mime_type: string;
}

export function fileUrl(documentId: string, versionId: string, page?: number | null) {
  return `/api/documents/${documentId}/versions/${versionId}/file${page ? `#page=${page}` : ""}`;
}

export function pagesLabel(start: number | null, end: number | null) {
  if (start == null) return null;
  return end != null && end !== start ? `pp. ${start}–${end}` : `p. ${start}`;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
