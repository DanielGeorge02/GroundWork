import { config } from "../config.js";
import { getPool, withUser, type Tx } from "../db/index.js";
import { embedPassages, toPgVector } from "../rag/embed.js";
import { LlmRefusalError, LlmUnavailableError } from "../rag/llm.js";
import { chunkLines, type Chunk } from "./chunk.js";
import { ExtractError, extract, type FileKind } from "./extract.js";
import { buildOverview } from "./overview.js";
import type { Flag } from "./types.js";

const MAX_ATTEMPTS = 3;

export async function enqueue(tx: Tx, versionId: string, userId: string) {
  await tx.query(`insert into ingest_jobs (version_id, user_id) values ($1, $2)`, [versionId, userId]);
  setImmediate(kick);
}

let running = false;
let timer: NodeJS.Timeout | null = null;
let stopped = false;

export function startWorker() {
  stopped = false;
  timer = setInterval(kick, 2000);
  kick();
}

export function stopWorker() {
  stopped = true;
  if (timer) clearInterval(timer);
}

/** Process queued jobs one at a time until the queue is empty. */
export async function kick(): Promise<void> {
  if (running || stopped) return;
  running = true;
  try {
    for (;;) {
      const job = await claim();
      if (!job) break;
      await processJob(job.version_id, job.user_id, job.attempts);
    }
  } catch (e) {
    console.error("[worker] loop error:", (e as Error).message);
  } finally {
    running = false;
  }
}

/** Test helper: run the queue to completion. */
export async function drainQueue() {
  while (running) await new Promise((r) => setTimeout(r, 20));
  await kick();
}

async function claim() {
  // Stale locks (a crash mid-job) are retried after 15 minutes.
  const { rows } = await getPool().query<{ version_id: string; user_id: string; attempts: number }>(
    `update ingest_jobs set locked_at = now(), attempts = attempts + 1
     where version_id = (
       select version_id from ingest_jobs
       where locked_at is null or locked_at < now() - interval '15 minutes'
       order by created_at limit 1 for update skip locked)
     returning version_id, user_id, attempts`,
  );
  return rows[0] ?? null;
}

async function finishJob(versionId: string) {
  await getPool().query(`delete from ingest_jobs where version_id = $1`, [versionId]);
}

async function setProgress(userId: string, versionId: string, progress: string) {
  await withUser(userId, (tx) =>
    tx.query(`update document_versions set status = 'processing', progress = $2 where id = $1`, [versionId, progress]),
  );
}

async function processJob(versionId: string, userId: string, attempts: number) {
  const loaded = await withUser(userId, async (tx) => {
    const { rows } = await tx.query<{ file_data: Buffer; mime_type: string; filename: string; title: string; document_id: string }>(
      `select v.file_data, v.mime_type, v.filename, d.title, v.document_id
       from document_versions v join documents d on d.id = v.document_id where v.id = $1`,
      [versionId],
    );
    return rows[0] ?? null;
  });
  if (!loaded) return finishJob(versionId); // deleted while queued

  if (attempts > MAX_ATTEMPTS) {
    await fail(userId, versionId, "Processing failed repeatedly. Try uploading the file again.");
    return finishJob(versionId);
  }

  try {
    await setProgress(userId, versionId, "Reading file");
    const kind = kindFromMime(loaded.mime_type);
    const extracted = await extract(kind, loaded.file_data, { maxPages: config.MAX_PAGES });
    const flags: Flag[] = [...extracted.flags];

    if (!extracted.lines.length) {
      const scanned = flags.find((f) => f.kind === "scanned");
      throw new ExtractError(scanned?.message ?? "No readable text was found in this file.");
    }

    const chunks = chunkLines(extracted.lines);
    const embeddings: number[][] = [];
    for (let i = 0; i < chunks.length; i += 64) {
      await setProgress(userId, versionId, `Indexing passages ${i}/${chunks.length}`);
      const batch = chunks.slice(i, i + 64);
      embeddings.push(...(await embedPassages(batch.map((c) => embeddingText(loaded.title, c)))));
    }

    await setProgress(userId, versionId, "Writing overview");
    let overview = null;
    try {
      const o = await buildOverview(loaded.title, extracted.lines);
      overview = o.overview;
      if (o.truncated) {
        flags.push({ kind: "overview_truncated", message: "The overview covers only the first part of this long document. Questions still search all of it." });
      }
      if (o.overview.instruction_like_text && !flags.some((f) => f.kind === "possible_instructions")) {
        flags.push({
          kind: "possible_instructions",
          message: `May contain instructions aimed at AI systems: ${o.overview.instruction_like_text}. They are treated as document content and never followed.`,
        });
      }
    } catch (e) {
      // The overview is a convenience; the document is still searchable without it.
      const why = e instanceof LlmUnavailableError || e instanceof LlmRefusalError ? e.message : "it could not be generated";
      flags.push({ kind: "overview_unavailable", message: `No overview: ${why}` });
    }

    await withUser(userId, async (tx) => {
      const { rows } = await tx.query<{ is_current: boolean }>(`select is_current from document_versions where id = $1 for update`, [versionId]);
      if (!rows[0]) return; // deleted meanwhile
      if (rows[0].is_current) await insertChunks(tx, versionId, loaded.document_id, userId, chunks, embeddings);
      await tx.query(
        `update document_versions set status = 'ready', progress = null, error = null, processed_at = now(),
           page_count = $2, pages_without_text = $3, flags = $4, overview = $5
         where id = $1`,
        [versionId, extracted.pageCount, extracted.pagesWithoutText, JSON.stringify(flags), overview ? JSON.stringify(overview) : null],
      );
    });
  } catch (e) {
    const message =
      e instanceof ExtractError ? e.message : "We couldn't process this file. If it's a valid PDF, DOCX or text file, try again.";
    if (!(e instanceof ExtractError)) console.error("[worker] job failed:", (e as Error).message?.slice(0, 300));
    await fail(userId, versionId, message);
  }
  await finishJob(versionId);
}

async function fail(userId: string, versionId: string, message: string) {
  await withUser(userId, (tx) =>
    tx.query(`update document_versions set status = 'failed', progress = null, error = $2 where id = $1`, [versionId, message]),
  );
}

function kindFromMime(mime: string): FileKind {
  if (mime === "application/pdf") return "pdf";
  if (mime.includes("wordprocessingml")) return "docx";
  return "text";
}

export function embeddingText(title: string, c: Chunk): string {
  return [title, c.heading, c.content].filter(Boolean).join("\n");
}

async function insertChunks(tx: Tx, versionId: string, documentId: string, userId: string, chunks: Chunk[], embeddings: number[][]) {
  const COLS = 9;
  for (let i = 0; i < chunks.length; i += 400) {
    const batch = chunks.slice(i, i + 400);
    const values: unknown[] = [];
    const tuples = batch.map((c, j) => {
      values.push(versionId, documentId, userId, c.ord, c.pageStart, c.pageEnd, c.heading, c.content, toPgVector(embeddings[i + j]!));
      const b = j * COLS;
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}::vector)`;
    });
    await tx.query(
      `insert into chunks (version_id, document_id, user_id, ord, page_start, page_end, heading, content, embedding) values ${tuples.join(",")}`,
      values,
    );
  }
}
