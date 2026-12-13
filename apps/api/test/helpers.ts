import crypto from "node:crypto";
import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";
import type { StructuredRequest } from "../src/rag/llm.js";

/** Deterministic bag-of-words embedding: similar wording -> similar vectors. */
export async function fakeEmbed(texts: string[]): Promise<number[][]> {
  return texts.map((t) => {
    const v = new Array<number>(384).fill(0);
    for (const w of t.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      const h = crypto.createHash("md5").update(w).digest();
      const i = h.readUInt16BE(0) % 384;
      v[i] = (v[i] ?? 0) + 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  });
}

export interface SourceInPrompt {
  id: string;
  document: string;
  content: string;
}

export function sourcesFromPrompt(user: string): SourceInPrompt[] {
  const out: SourceInPrompt[] = [];
  const re = /<source id="(S\d+)" document=("(?:[^"\\]|\\.)*")[^>]*>\n([\s\S]*?)\n<\/source>/g;
  for (const m of user.matchAll(re)) out.push({ id: m[1]!, document: JSON.parse(m[2]!), content: m[3]! });
  return out;
}

type Req = StructuredRequest<never>;
type Handler = (req: Req) => unknown;

/**
 * Fake model. Overview and rewrite calls get canned answers; answer calls go
 * to state.onAnswer, which tests set per case.
 */
export function makeFakeModel() {
  const state: { onAnswer: Handler; calls: Req[] } = {
    onAnswer: () => ({ status: "not_found", statements: [], missing: "nothing", conflicts: null }),
    calls: [],
  };
  const fn = async (req: Req) => {
    state.calls.push(req);
    if (req.system.startsWith("You write a short, factual briefing")) {
      return {
        document_type: "Test document",
        summary: "A test document.",
        key_points: [],
        suggested_questions: [],
        instruction_like_text: null,
      };
    }
    if (req.system.startsWith("Rewrite the user's latest question")) {
      const q = /Latest question: ([\s\S]*)$/.exec(req.user)?.[1] ?? "";
      return { standalone_question: q.trim() };
    }
    return state.onAnswer(req);
  };
  return { fn: fn as never, state };
}

/** Answer by quoting the first source that contains `needle`. */
export function quoteAnswer(needle: string, statement: string): Handler {
  return (req) => {
    const src = sourcesFromPrompt(req.user).find((s) => s.content.includes(needle));
    if (!src) return { status: "not_found", statements: [], missing: "not in sources", conflicts: null };
    return {
      status: "answered",
      statements: [{ text: statement, citations: [{ source_id: src.id, quote: needle }] }],
      missing: null,
      conflicts: null,
    };
  };
}

export async function makePdf(pages: ((p: PDFPage, f: PDFFont, b: PDFFont) => void)[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const draw of pages) draw(doc.addPage([600, 800]), font, bold);
  return Buffer.from(await doc.save());
}
