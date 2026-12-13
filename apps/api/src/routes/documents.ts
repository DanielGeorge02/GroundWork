import crypto from "node:crypto";
import { Router, type Request } from "express";
import multer from "multer";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { requireAuth, type AuthedRequest } from "../auth/auth.js";
import { config } from "../config.js";
import { withUser, type Tx } from "../db/index.js";
import { MIME, sniff } from "../ingest/extract.js";
import { enqueue } from "../ingest/worker.js";
import { HttpError, parse, uuidParam } from "../lib/http.js";

const uid = (req: Request) => (req as AuthedRequest).userId;

export function documentsRouter(opts: { rateLimit: boolean }) {
  const r = Router();
  r.use(["/documents", "/chunks"], requireAuth);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 5 },
  });
  const uploadLimiter = rateLimit({
    windowMs: 60 * 60_000,
    limit: 60,
    keyGenerator: (req) => uid(req),
    skip: () => !opts.rateLimit,
    message: { error: "Upload limit reached. Try again later.", code: "rate_limited" },
  });

  r.get("/documents", async (req, res) => {
    const docs = await withUser(uid(req), async (tx) => {
      const { rows } = await tx.query(
        `select d.id, d.title, d.created_at, d.updated_at,
                v.id as version_id, v.version_no, v.filename, v.mime_type, v.size_bytes, v.status, v.progress, v.error,
                v.page_count, v.flags, v.created_at as version_created_at, v.processed_at,
                (select count(*)::int from document_versions x where x.document_id = d.id) as version_count
         from documents d
         join document_versions v on v.document_id = d.id and v.is_current
         order by d.updated_at desc`,
      );
      return rows;
    });
    res.json({ documents: docs });
  });

  r.get("/documents/:id", async (req, res) => {
    const id = parse(uuidParam, req.params.id);
    const out = await withUser(uid(req), async (tx) => {
      const d = (await tx.query(`select id, title, created_at, updated_at from documents where id = $1`, [id])).rows[0];
      if (!d) return null;
      const versions = (
        await tx.query(
          `select id, version_no, filename, mime_type, size_bytes, sha256, status, progress, error, page_count,
                  pages_without_text, is_current, overview, flags, created_at, processed_at,
                  (select count(*)::int from chunks c where c.version_id = v.id) as passage_count
           from document_versions v where document_id = $1 order by version_no desc`,
          [id],
        )
      ).rows;
      return { ...d, versions };
    });
    if (!out) throw new HttpError(404, "Document not found.", "not_found");
    res.json({ document: out });
  });

  /**
   * Upload a new document, or (with documentId) a new version of an existing
   * one. A new version becomes current immediately and the previous version's
   * passages are deleted in the same transaction, so no answer can come from
   * the old text once the upload is accepted.
   */
  r.post("/documents", uploadLimiter, upload.single("file"), async (req, res) => {
    const file = req.file;
    if (!file) throw new HttpError(400, "Choose a file to upload.", "no_file");
    const body = parse(
      z.object({ documentId: z.string().uuid().optional(), title: z.string().trim().min(1).max(200).optional() }),
      req.body ?? {},
    );
    // multer decodes multipart filenames as latin1
    const filename = Buffer.from(file.originalname, "latin1").toString("utf8").replace(/[\\/\u0000-\u001f]/g, "_").slice(0, 200);
    const kind = sniff(file.buffer, filename);
    if (!kind) throw new HttpError(415, "Unsupported file. Upload a PDF, Word (.docx), text or Markdown file.", "unsupported_type");
    const sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");
    const userId = uid(req);

    const result = await withUser(userId, async (tx) => {
      if (body.documentId) return addVersion(tx, userId, body.documentId, { filename, kind, sha256, buf: file.buffer });
      const dup = (
        await tx.query<{ document_id: string; title: string }>(
          `select v.document_id, d.title from document_versions v join documents d on d.id = v.document_id
           where v.sha256 = $1 and v.is_current limit 1`,
          [sha256],
        )
      ).rows[0];
      if (dup) {
        throw new HttpError(409, `You've already uploaded this exact file as "${dup.title}".`, "duplicate");
      }
      const title = body.title ?? (filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || filename);
      const d = (await tx.query<{ id: string }>(`insert into documents (user_id, title) values ($1, $2) returning id`, [userId, title])).rows[0]!;
      const v = await insertVersion(tx, userId, d.id, 1, { filename, kind, sha256, buf: file.buffer });
      return { documentId: d.id, versionId: v, versionNo: 1 };
    });
    res.status(201).json(result);
  });

  r.patch("/documents/:id", async (req, res) => {
    const id = parse(uuidParam, req.params.id);
    const { title } = parse(z.object({ title: z.string().trim().min(1).max(200) }), req.body);
    const n = await withUser(uid(req), (tx) => tx.query(`update documents set title = $2, updated_at = now() where id = $1`, [id, title]));
    if (!n.rowCount) throw new HttpError(404, "Document not found.", "not_found");
    res.json({ ok: true });
  });

  /**
   * Delete a document and everything derived from it: every version, the
   * stored files, passages and embeddings. Past answers that drew on it are
   * redacted (their text and quotes are removed), because they contain
   * content taken from the document.
   */
  r.delete("/documents/:id", async (req, res) => {
    const id = parse(uuidParam, req.params.id);
    const redacted = await withUser(uid(req), async (tx) => {
      const exists = await tx.query(`select 1 from documents where id = $1 for update`, [id]);
      if (!exists.rowCount) throw new HttpError(404, "Document not found.", "not_found");
      const n = await redactAnswers(tx, `document_id = $1`, [id]);
      await tx.query(`delete from message_sources where document_id = $1`, [id]);
      await tx.query(`delete from documents where id = $1`, [id]);
      return n;
    });
    res.json({ ok: true, redactedAnswers: redacted });
  });

  /** Delete one old (non-current) version. To remove the current version, delete the document or upload a newer one. */
  r.delete("/documents/:id/versions/:versionId", async (req, res) => {
    const id = parse(uuidParam, req.params.id);
    const versionId = parse(uuidParam, req.params.versionId);
    const redacted = await withUser(uid(req), async (tx) => {
      const v = (
        await tx.query<{ is_current: boolean }>(`select is_current from document_versions where id = $1 and document_id = $2 for update`, [
          versionId,
          id,
        ])
      ).rows[0];
      if (!v) throw new HttpError(404, "Version not found.", "not_found");
      if (v.is_current) throw new HttpError(409, "This is the current version. Delete the whole document instead.", "is_current");
      const n = await redactAnswers(tx, `version_id = $1`, [versionId]);
      await tx.query(`delete from message_sources where version_id = $1`, [versionId]);
      await tx.query(`delete from document_versions where id = $1`, [versionId]);
      return n;
    });
    res.json({ ok: true, redactedAnswers: redacted });
  });

  /** The original file, for checking an answer against the real page. */
  r.get("/documents/:id/versions/:versionId/file", async (req, res) => {
    const id = parse(uuidParam, req.params.id);
    const versionId = parse(uuidParam, req.params.versionId);
    const row = await withUser(uid(req), async (tx) => {
      const { rows } = await tx.query<{ file_data: Buffer | null; mime_type: string; filename: string }>(
        `select file_data, mime_type, filename from document_versions where id = $1 and document_id = $2`,
        [versionId, id],
      );
      return rows[0];
    });
    if (!row?.file_data) throw new HttpError(404, "File not found.", "not_found");
    const isPdf = row.mime_type === MIME.pdf;
    const disposition = isPdf || row.mime_type.startsWith("text/") ? "inline" : "attachment";
    res.setHeader("Content-Type", row.mime_type);
    res.setHeader("Content-Disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Uploaded files are untrusted: never let one run script on our origin.
    // Chrome's PDF viewer won't render under a CSP sandbox, so PDFs keep the
    // default policy (they're shown by the browser's own viewer, not as HTML).
    if (!isPdf) res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
    res.send(row.file_data);
  });

  r.get("/chunks/:id", async (req, res) => {
    const id = parse(uuidParam, req.params.id);
    const chunk = await withUser(uid(req), async (tx) => {
      const { rows } = await tx.query(
        `select c.id, c.document_id, c.version_id, c.page_start, c.page_end, c.heading, c.content,
                d.title, v.version_no, v.is_current, v.mime_type
         from chunks c join documents d on d.id = c.document_id join document_versions v on v.id = c.version_id
         where c.id = $1`,
        [id],
      );
      return rows[0];
    });
    if (!chunk) throw new HttpError(404, "This passage no longer exists. Its document was replaced or deleted.", "not_found");
    res.json({ chunk });
  });

  return r;
}

interface NewFile {
  filename: string;
  kind: keyof typeof MIME;
  sha256: string;
  buf: Buffer;
}

async function insertVersion(tx: Tx, userId: string, documentId: string, versionNo: number, f: NewFile): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `insert into document_versions (document_id, user_id, version_no, filename, mime_type, size_bytes, sha256, file_data, is_current)
     values ($1, $2, $3, $4, $5, $6, $7, $8, true) returning id`,
    [documentId, userId, versionNo, f.filename, MIME[f.kind], f.buf.length, f.sha256, f.buf],
  );
  const versionId = rows[0]!.id;
  await enqueue(tx, versionId, userId);
  return versionId;
}

async function addVersion(tx: Tx, userId: string, documentId: string, f: NewFile) {
  const doc = (await tx.query(`select id from documents where id = $1 for update`, [documentId])).rows[0];
  if (!doc) throw new HttpError(404, "Document not found.", "not_found");
  const cur = (
    await tx.query<{ sha256: string; max: number }>(
      `select (select sha256 from document_versions where document_id = $1 and is_current) as sha256,
              (select max(version_no) from document_versions where document_id = $1) as max`,
      [documentId],
    )
  ).rows[0]!;
  if (cur.sha256 === f.sha256) throw new HttpError(409, "This file is identical to the current version.", "duplicate");
  await tx.query(`update document_versions set is_current = false where document_id = $1 and is_current`, [documentId]);
  await tx.query(`delete from chunks where document_id = $1`, [documentId]);
  const versionNo = (cur.max ?? 0) + 1;
  const versionId = await insertVersion(tx, userId, documentId, versionNo, f);
  await tx.query(`update documents set updated_at = now() where id = $1`, [documentId]);
  return { documentId, versionId, versionNo };
}

/** Remove the content of assistant answers that used the given source(s). Returns how many were redacted. */
async function redactAnswers(tx: Tx, where: string, params: unknown[]): Promise<number> {
  const { rowCount } = await tx.query(
    `update messages set answer = null, content = null, redacted_at = now()
     where redacted_at is null and id in (select message_id from message_sources where ${where})`,
    params,
  );
  return rowCount ?? 0;
}
