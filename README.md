# Groundwork

Ask questions about your own documents (contracts, policies, manuals, reports) and get answers you can check: every sentence comes with the exact passage it was taken from, and the app would rather say "the documents don't say" than guess.

TypeScript throughout: Next.js 16 + Tailwind CSS 4 frontend, Express 5 backend, Postgres with pgvector (embedded locally, or a free Neon database in the cloud), and a free AI service for answering (Google Gemini by default, or Groq).

---

## Run it

Requires Node.js 20 or newer.

```bash
npm install
cp .env.example .env      # then paste a free Gemini key into LLM_API_KEY
npm run dev               # API on :4000, web on http://localhost:3000
```

That one `npm run dev` starts everything. With no `DATABASE_URL`, the API uses an embedded Postgres (PGlite + pgvector) stored in `apps/api/.data/`, so nothing else needs installing.

- **AI service (free).** Without a key, uploads still get indexed but questions return "the AI service isn't configured".
  - `gemini` (default): create a free key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) and set `LLM_API_KEY=<key>` in `.env`.
  - `groq`: free. Key from [console.groq.com/keys](https://console.groq.com/keys), `LLM_PROVIDER=groq`, `LLM_API_KEY=<key>`. Its free per-minute limit is small, so overviews only read the first part of long documents.
  - `openai-compatible`: any other service with an OpenAI-style Chat Completions API (`LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`).
  - **Free tiers are not private.** Google's terms for the unpaid Gemini API say prompts and responses are used to improve its products and may be read by human reviewers. Fine for trying the app with public documents; not for confidential ones. Free models and limits also change often: if answers stop, check the provider's console and set `LLM_MODEL` to a current model.
- **Cloud database.** Create a free [Neon](https://neon.tech) project and put its connection string in `DATABASE_URL`. Migrations run on start. pgvector is available on Neon; the app creates the extension itself.
- **First run** downloads the embedding model (bge-small-en-v1.5, 8-bit, about 35 MB) into `apps/api/.data/model-cache`. The first upload waits for it.
- **Production build:** `npm run build && npm start`.
- **Tests:** `npm test` (44 tests: extraction, chunking, citation verification, the free-provider adapter, and API tests for auth, isolation between users, versions and deletion; they use a stand-in model, so they need no credentials and cost nothing).

## Deploy (free)

**Live:** https://ground-work-gamma.vercel.app (the API behind it: https://groundwork-api-30z9.onrender.com/health).

The website runs on **Vercel**, the API on **Render** (free plan) and the database on **Neon**. The browser only talks to the Vercel site; Vercel forwards `/api/*` to Render, so the session cookie stays first-party.

1. **Neon:** create a project (pgvector is available) and copy its connection string.
2. **Render (API):** New → Blueprint → pick this repository. `render.yaml` sets everything except two secrets Render asks for:
   - `DATABASE_URL`: the Neon connection string.
   - `LLM_API_KEY`: your Gemini key.
3. **Vercel (website):** New Project → import this repository → Root Directory `apps/web` → add the environment variable `API_URL` = the Render service address (e.g. `https://groundwork-api.onrender.com`) → Deploy.
4. If your Vercel address differs, change `CORS_ORIGINS` in `render.yaml` to it and push; Render redeploys the API.

Free-plan limits to expect: the API sleeps after 15 minutes without visitors and the next visit waits about a minute while it wakes; it has 0.1 CPU and 512 MB RAM, so large PDFs index slowly; Vercel cuts off a proxied request after 120 seconds.

---

## How it works

```
upload ─► sniff type ─► store file ─► queue job
                                      │
          worker: extract (layout-aware) ─► chunk ─► embed locally ─► store chunks
                                      └► AI: short overview + "instruction-like text" check

question ─► rewrite as standalone (if it's a follow-up) ─► embed
         ─► hybrid search (vector + keyword, RRF) over *current* versions of *your* documents
         ─► the AI answers as statements, each with exact quotes from numbered sources
         ─► server verifies every quote and number against the source text
         ─► show verified statements only, with clickable citations
```

### Ingestion (`apps/api/src/ingest`)

- **File type is sniffed from the bytes**, not the extension or the browser's MIME type. Accepted: PDF, DOCX, plain text and Markdown. Anything else is refused with a clear message.
- **PDFs are rebuilt from text positions** (pdf.js). Text items are grouped into lines by their y-coordinate; wide horizontal gaps split a line into cells, so table rows come out as `Plan | Monthly fee | Late fee` instead of one run-on string. Two-column pages are detected and read column by column. Headings are detected by font size. Running headers and footers (the same text in the top or bottom margin on most pages) are removed so they don't pollute search results.
- **Problems are flagged, not hidden.** Pages with no selectable text (scanned or image-only), fully scanned files, text too small to see (a known trick for hiding instructions), and passages that read like instructions to an AI are all recorded and shown on the document page. A fully scanned PDF fails with an explanation rather than producing an empty, silently useless document.
- **Chunking follows structure**: a new section starts a new chunk, tables are kept together where possible, and when a long table has to be split, the continuation repeats the header row so numbers keep their column names. Every chunk remembers its section heading and page range.
- **Embeddings run locally** (Transformers.js, bge-small-en-v1.5). Document text is never sent to an embeddings provider.
- **Overview.** The AI writes a short briefing per document (type, summary, key points with pages, suggested questions) and lists any instruction-like text it noticed. This is aimed at "half my documents were written by someone else and I don't know what's in them". It is labelled as unverified AI output in the UI, because unlike answers it is not checked against quotes.

### Answering (`apps/api/src/rag`)

1. **Retrieval** combines pgvector cosine similarity with Postgres full-text search (reciprocal rank fusion), because exact terms like clause numbers, product names and figures are often missed by vectors alone. It searches only the user's documents and only their current, ready versions. The top 8 passages are used, plus the passage right after each of the top 3 (tables and sentences often continue across a chunk boundary).
2. **The AI answers with structured output** (Zod schema): a status (`answered` / `partial` / `not_found`), a list of one-fact statements, each with one or more citations `{source_id, quote}`, plus `missing` and `conflicts`. The system prompt forbids outside knowledge and requires that disagreements between sources be shown, not resolved.
3. **The server verifies every citation** (`verify.ts`): each quote must appear in the cited source (after normalising whitespace, quotes and dashes; `...` may join exact fragments), and every number in a statement must appear in its verified quotes. A statement that fails is withheld, and the UI says how many were withheld. If nothing survives, the answer becomes "not found" and the closest passages are shown so the user can look for themselves.
4. **Citations are checkable.** Clicking one opens the passage with the quote highlighted, and links to the original file at that page.

### Privacy and isolation

- Every table holding user content has Postgres **row-level security**. Each request runs in a transaction that switches to a restricted role and sets `app.user_id`, so a missing `WHERE user_id = …` in a query returns nothing rather than someone else's data. A test connects as that role directly to confirm it.
- Sessions are random tokens in an httpOnly, SameSite=Lax cookie (only a SHA-256 hash is stored). Passwords use bcrypt. State-changing requests check `Origin`. Auth endpoints are rate-limited. All API responses are `Cache-Control: private, no-store`. The API listens on 127.0.0.1 by default and is reached through the Next.js proxy.
- Files are served back with `nosniff` and a sandboxing CSP, so an uploaded HTML-in-disguise can't run script on the app's origin.

### Versions

Uploading a file with a similar name suggests "new version of X" (you choose). The new version becomes current immediately and **the old version's passages are deleted from the search index in the same transaction**, so no answer can come from it, even while the new version is still processing. The old file is kept so you can open it, and you can delete it. Past answers that cited an old version are marked "this answer used version 1, which has been replaced (now v2)" instead of silently looking current.

### Deletion

Deleting a document deletes the file, all its versions, passages and embeddings. Any saved answer that cited it is **redacted** (its text and quotes are removed, leaving "this answer was removed because a document it was based on has been deleted"), since an answer built from a document is something taken from it. Deleting a conversation or the whole account (password required) deletes everything belonging to it.

---

## Decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| **Verify quotes in code instead of trusting the model** | "A wrong answer is worse than no answer." Asking for citations is not enough; models can produce plausible quotes. Checking them is cheap and deterministic. | Some correct statements get withheld when the model paraphrases in a quote. I chose that side of the trade-off on purpose and say so in the UI. |
| **Numbers must appear in the quote** | The most damaging wrong answers in contracts and reports are wrong figures. | A correct calculated value (e.g. a sum) is withheld. Arithmetic over documents is not supported in v1. |
| **Old versions leave the index immediately** | "I can't have answers coming from the old one." | For a minute or two while a new version processes, questions about that document find nothing. Better than stale answers. |
| **Redact answers when their source is deleted** | "Gone" should include what was derived from it. | Chat history gets holes. That is the point. |
| **Local embeddings** | Fewer third parties see the documents. No embeddings key or bill. | Ingestion uses CPU in the API process; a small English model is weaker on other languages. |
| **Embedded Postgres by default, Neon for the cloud** | One command runs everything with no Docker or account; the same SQL (pgvector, RLS, full-text search) runs on Neon. | PGlite is single-connection: fine for one person's machine, not for a multi-user server. |
| **No ANN (HNSW) index** | With an approximate index, Postgres filters by user *after* the index scan, so a user with few documents among many can get no results. An exact scan over one user's chunks is fast at this scale. | Gets slow for users with very large libraries (hundreds of thousands of chunks). Then: per-user partitioning or a filtered ANN index. |
| **Row-level security as well as `WHERE user_id`** | Privacy shouldn't depend on every query being written correctly. | Every request is a transaction; a bit more ceremony in the code. |
| **Structured output + a strict prompt** | Asking for a fixed JSON shape makes replies machine-checkable; the prompt forbids outside knowledge and requires exact quotes. | Free models follow long instructions less reliably than paid ones, so more answers end as "not found". |
| **Free AI services through one OpenAI-style adapter** | Gemini and Groq (and most others) accept the same Chat Completions request, so one small adapter covers them all. It asks for JSON-schema output, falls back to plain JSON mode where that isn't supported, and still validates every reply. Quote verification is unchanged, so a weaker free model produces more "not found" answers, not more wrong ones. | Free tiers keep or review data, have daily limits, and models get retired. Not suitable for confidential documents. |
| **Overview is labelled unverified** | It's genuinely useful for documents you didn't write, but it is a summary, and summaries can't be quote-checked the same way. | Users must read the label. |
| **In-process job queue in Postgres** | No Redis or separate worker to run; jobs survive restarts and retry up to 3 times. | Long PDFs block the API's event loop while being parsed. The next step is a separate worker process (the queue already supports it). |

---

## Not built (and why)

- **OCR for scanned pages.** Real OCR (with confidence handling, so misread figures don't become confident wrong answers) is a project of its own. Instead, scanned pages are detected and flagged, and a fully scanned file is rejected with an explanation. This is the most likely gap users will hit.
- **Spreadsheets (XLSX/CSV), PowerPoint, images, HTML.** Spreadsheets need a different answering approach (calculation, not quotation). Refused clearly rather than handled badly.
- **Streaming answers.** Verification needs the complete answer before anything is shown; streaming unverified text would undercut the main promise. A progress indicator is shown instead.
- **Sharing, teams, SSO.** The requirements are about one person's private documents. Sharing changes the privacy model and deserves its own design.
- **Answering by calculation** ("what's the total of these fees?"). See the numbers rule above.
- **Email verification and password reset.** Needs an email provider; out of scope for a first version.

---

## Biggest risks

1. **Extraction quality on real PDFs.** Tables without ruling, rotated pages, multi-column layouts with spanning headers, and footnotes can come out in the wrong order. If the text is wrong, verification will happily confirm a quote of the wrong text. The flags and the "open original at page N" link are the mitigation; more real-world test documents are the fix.
2. **Data leaving the machine.** Passages relevant to a question, and the first part of each document (up to ~120k characters on Gemini) for the overview, are sent to the AI service. On free tiers the provider may keep, use and have people read that data (Google's unpaid-tier terms say so). Do not use free tiers for confidential documents; a paid tier with no-training terms is needed for that.
3. **"Deleted" vs backups.** Rows are deleted at once, but a cloud database's point-in-time restore (Neon keeps history) and Postgres dead tuples still hold the bytes for a while. A real deletion promise needs a stated retention window and history settings to match.
4. **Prompt injection from other people's documents.** Sources are marked as untrusted data, instruction-like text is flagged, invisible text is excluded, and every claim must be quoted from the documents, which limits what an injection can make the app say. It cannot stop a document that *states* something false in plain sight; the citation shows the user where it came from.
5. **Over-cautious answers.** Strict verification will sometimes withhold true statements. If users see "not found" too often they will stop trusting the app in the other direction. Track the withheld rate.
6. **Little testing against a real model.** Most testing used a stand-in model; real Gemini answers have been checked on only a few documents, so the first real questions should be watched closely.
7. **Free-tier limits.** One AI call per question (two for a follow-up) and one per upload, all through one shared key. When the daily free quota runs out, every user gets "the free AI quota is used up" until it resets. A paid tier or per-user limits are needed before wider use.
8. **Free hosting.** The hosted API (Render free) sleeps when idle, has 0.1 CPU and 512 MB RAM, and loses its disk on restart. A restart in the middle of indexing is retried after 15 minutes. Uploaded files and documents live in Neon, so nothing stored is lost, but a large upload can be slow or hit the memory limit.

---

## Repository layout

```
apps/api     Express API: auth, documents, ingestion worker, retrieval, answering
  src/db         schema + migrations (RLS), connection, per-user transactions
  src/ingest     PDF/DOCX/text extraction, chunking, overview, job worker
  src/rag        embeddings, hybrid retrieval, AI calls (OpenAI-style API), citation verification
  test/          vitest: unit + API tests with a stand-in model
apps/web     Next.js app: sign-in, workspace (chat), document pages
docs/        BACKEND-GUIDE.md: step-by-step build history, full schema, every backend flow
             POSTGRES-BY-EXAMPLE.md: runnable SQL lessons for every Postgres idea used here
render.yaml  Render Blueprint for hosting the API (the website deploys on Vercel)
CLAUDE.md    working notes for AI coding assistants (also read by Cursor via .cursor/rules)
```

## AI setup

Built with Claude Code. `CLAUDE.md` holds the project's rules for AI assistants (the invariants that must not regress: verification, RLS, versioning, deletion), and `.cursor/rules/project.mdc` points Cursor at the same file. `apps/web/AGENTS.md` is generated by Next.js itself.
