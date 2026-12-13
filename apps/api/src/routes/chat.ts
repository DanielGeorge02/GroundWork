import { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { requireAuth, type AuthedRequest } from "../auth/auth.js";
import { withUser } from "../db/index.js";
import { HttpError, parse, uuidParam } from "../lib/http.js";
import { answerQuestion, makeStandalone, type Answer } from "../rag/answer.js";
import { embedQuery } from "../rag/embed.js";
import { LlmRefusalError, LlmUnavailableError } from "../rag/llm.js";
import { retrieve } from "../rag/retrieve.js";

const uid = (req: Request) => (req as AuthedRequest).userId;

const AskBody = z.object({
  question: z.string().trim().min(2, "Type a question").max(2000),
  conversationId: z.string().uuid().optional(),
  documentIds: z.array(z.string().uuid()).max(100).optional(),
});

export function answerToText(a: Answer | null): string {
  if (!a) return "";
  return a.statements.map((s) => s.text).join(" ") || a.missing || "";
}

export function chatRouter(opts: { rateLimit: boolean }) {
  const r = Router();
  r.use(["/ask", "/conversations"], requireAuth);
  const askLimiter = rateLimit({
    windowMs: 60_000,
    limit: 20,
    keyGenerator: (req) => uid(req),
    skip: () => !opts.rateLimit,
    message: { error: "You're asking questions very quickly. Wait a moment and try again.", code: "rate_limited" },
  });

  r.post("/ask", askLimiter, async (req, res) => {
    const userId = uid(req);
    const body = parse(AskBody, req.body);

    // 1. Conversation context (for follow-up questions). Short transaction; no model calls inside.
    const history = await withUser(userId, async (tx) => {
      if (!body.conversationId) return [];
      const c = await tx.query(`select 1 from conversations where id = $1`, [body.conversationId]);
      if (!c.rowCount) throw new HttpError(404, "Conversation not found.", "not_found");
      const { rows } = await tx.query<{ role: string; content: string | null; answer: Answer | null }>(
        `select role, content, answer from messages where conversation_id = $1 and redacted_at is null order by created_at desc limit 6`,
        [body.conversationId],
      );
      const pairs: { question: string; answer: string }[] = [];
      const ordered = rows.reverse();
      for (let i = 0; i < ordered.length - 1; i++) {
        const q = ordered[i]!;
        const a = ordered[i + 1]!;
        if (q.role === "user" && a.role === "assistant") pairs.push({ question: q.content ?? "", answer: answerToText(a.answer) });
      }
      return pairs;
    });

    let answer: Answer;
    try {
      const standalone = await makeStandalone(history, body.question);
      const qvec = await embedQuery(standalone);
      const passages = await withUser(userId, (tx) => retrieve(tx, userId, standalone, qvec, { documentIds: body.documentIds }));
      answer = await answerQuestion(standalone, passages);
      if (standalone !== body.question) answer.standaloneQuestion = standalone;
    } catch (e) {
      if (e instanceof LlmUnavailableError) throw new HttpError(503, e.message, "llm_unavailable");
      if (e instanceof LlmRefusalError) {
        answer = {
          status: "not_found",
          statements: [],
          citations: [],
          missing: "The AI model declined to answer this question, so no answer is given.",
          conflicts: null,
          withheld: 0,
          related: [],
        };
      } else throw e;
    }

    // 2. Persist the exchange, and which document versions it drew on.
    const saved = await withUser(userId, async (tx) => {
      let conversationId = body.conversationId;
      if (!conversationId) {
        const title = body.question.length > 80 ? `${body.question.slice(0, 77)}...` : body.question;
        conversationId = (await tx.query<{ id: string }>(`insert into conversations (user_id, title) values ($1, $2) returning id`, [userId, title]))
          .rows[0]!.id;
      } else {
        await tx.query(`update conversations set updated_at = now() where id = $1`, [conversationId]);
      }
      const q = (
        await tx.query(
          `insert into messages (conversation_id, user_id, role, content) values ($1, $2, 'user', $3) returning id, role, content, answer, redacted_at, created_at`,
          [conversationId, userId, body.question],
        )
      ).rows[0];
      const a = (
        await tx.query(
          `insert into messages (conversation_id, user_id, role, answer, created_at) values ($1, $2, 'assistant', $3, now() + interval '1 millisecond')
           returning id, role, content, answer, redacted_at, created_at`,
          [conversationId, userId, JSON.stringify(answer)],
        )
      ).rows[0];
      const sources = new Map<string, string>();
      for (const c of answer.citations) sources.set(c.versionId, c.documentId);
      for (const c of answer.related) sources.set(c.versionId, c.documentId);
      for (const [versionId, documentId] of sources) {
        await tx.query(`insert into message_sources (message_id, user_id, document_id, version_id) values ($1, $2, $3, $4) on conflict do nothing`, [
          a.id,
          userId,
          documentId,
          versionId,
        ]);
      }
      return { conversationId, messages: await annotate(tx, [q, a]) };
    });
    res.json(saved);
  });

  r.get("/conversations", async (req, res) => {
    const rows = await withUser(uid(req), async (tx) =>
      (await tx.query(`select id, title, created_at, updated_at from conversations order by updated_at desc limit 200`)).rows,
    );
    res.json({ conversations: rows });
  });

  r.get("/conversations/:id", async (req, res) => {
    const id = parse(uuidParam, req.params.id);
    const out = await withUser(uid(req), async (tx) => {
      const c = (await tx.query(`select id, title, created_at, updated_at from conversations where id = $1`, [id])).rows[0];
      if (!c) return null;
      const msgs = (
        await tx.query(`select id, role, content, answer, redacted_at, created_at from messages where conversation_id = $1 order by created_at`, [id])
      ).rows;
      return { ...c, messages: await annotate(tx, msgs) };
    });
    if (!out) throw new HttpError(404, "Conversation not found.", "not_found");
    res.json({ conversation: out });
  });

  r.delete("/conversations/:id", async (req, res) => {
    const id = parse(uuidParam, req.params.id);
    const n = await withUser(uid(req), (tx) => tx.query(`delete from conversations where id = $1`, [id]));
    if (!n.rowCount) throw new HttpError(404, "Conversation not found.", "not_found");
    res.json({ ok: true });
  });

  return r;
}

/**
 * Mark each citation with the state of the version it came from, so the UI
 * can warn when an older answer relied on a version that has since been
 * replaced.
 */
async function annotate(tx: import("../db/index.js").Tx, msgs: Record<string, unknown>[]) {
  const versionIds = new Set<string>();
  for (const m of msgs) for (const c of (m.answer as Answer | null)?.citations ?? []) versionIds.add(c.versionId);
  const state = new Map<string, { current: boolean; latest: number }>();
  if (versionIds.size) {
    const { rows } = await tx.query<{ id: string; is_current: boolean; latest: number }>(
      `select v.id, v.is_current, (select max(version_no) from document_versions x where x.document_id = v.document_id) as latest
       from document_versions v where v.id = any($1::uuid[])`,
      [[...versionIds]],
    );
    for (const r of rows) state.set(r.id, { current: r.is_current, latest: r.latest });
  }
  return msgs.map((m) => {
    const a = m.answer as Answer | null;
    if (!a) return m;
    return {
      ...m,
      answer: {
        ...a,
        citations: a.citations.map((c) => {
          const s = state.get(c.versionId);
          return { ...c, sourceState: !s ? "deleted" : s.current ? "current" : "superseded", latestVersion: s?.latest ?? null };
        }),
      },
    };
  });
}
