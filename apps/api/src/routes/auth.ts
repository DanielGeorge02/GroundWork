import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import {
  clearSessionCookie,
  createSession,
  hashPassword,
  hashToken,
  readCookie,
  requireAuth,
  SESSION_COOKIE,
  setSessionCookie,
  verifyPassword,
  type AuthedRequest,
} from "../auth/auth.js";
import { getPool } from "../db/index.js";
import { HttpError, parse } from "../lib/http.js";

const Credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address").max(254),
  password: z.string().min(10, "Password must be at least 10 characters").max(200),
});

export function authRouter(opts: { rateLimit: boolean }) {
  const r = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: () => !opts.rateLimit,
    message: { error: "Too many attempts. Try again in a few minutes.", code: "rate_limited" },
  });

  r.post("/auth/signup", limiter, async (req, res) => {
    const { email, password } = parse(Credentials, req.body);
    const hash = await hashPassword(password);
    const { rows } = await getPool().query<{ id: string }>(
      `insert into users (email, password_hash) values ($1, $2) on conflict do nothing returning id`,
      [email, hash],
    );
    if (!rows[0]) throw new HttpError(409, "An account with this email already exists. Sign in instead.", "email_taken");
    const s = await createSession(rows[0].id);
    setSessionCookie(res, s.token, s.expires);
    res.status(201).json({ user: { id: rows[0].id, email } });
  });

  r.post("/auth/login", limiter, async (req, res) => {
    const { email, password } = parse(Credentials.extend({ password: z.string().min(1).max(200) }), req.body);
    const { rows } = await getPool().query<{ id: string; password_hash: string }>(
      `select id, password_hash from users where lower(email) = $1`,
      [email],
    );
    const ok = await verifyPassword(password, rows[0]?.password_hash);
    if (!rows[0] || !ok) throw new HttpError(401, "Email or password is incorrect.", "bad_credentials");
    const s = await createSession(rows[0].id);
    setSessionCookie(res, s.token, s.expires);
    res.json({ user: { id: rows[0].id, email } });
  });

  r.post("/auth/logout", async (req, res) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) await getPool().query(`delete from sessions where token_hash = $1`, [hashToken(token)]);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  r.get("/me", requireAuth, async (req, res) => {
    const a = req as AuthedRequest;
    res.json({ user: { id: a.userId, email: a.userEmail } });
  });

  /** Delete the account and everything in it. Requires the password again. */
  r.delete("/me", requireAuth, limiter, async (req, res) => {
    const a = req as AuthedRequest;
    const { password } = parse(z.object({ password: z.string().min(1) }), req.body);
    const { rows } = await getPool().query<{ password_hash: string }>(`select password_hash from users where id = $1`, [a.userId]);
    if (!(await verifyPassword(password, rows[0]?.password_hash))) throw new HttpError(401, "Password is incorrect.", "bad_credentials");
    // ON DELETE CASCADE removes documents, versions, file bytes, chunks, embeddings,
    // conversations, messages and sessions in this one statement.
    await getPool().query(`delete from users where id = $1`, [a.userId]);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  return r;
}
