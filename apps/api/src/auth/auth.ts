import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { getPool } from "../db/index.js";
import { config } from "../config.js";
import { HttpError } from "../lib/http.js";

export const SESSION_COOKIE = "docqa_session";
const SESSION_DAYS = 14;

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 12);
}

// A real hash to compare against when the email doesn't exist, so login time
// doesn't reveal which emails have accounts.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password-placeholder", 12);

export async function verifyPassword(pw: string, hash: string | undefined): Promise<boolean> {
  return bcrypt.compare(pw, hash ?? DUMMY_HASH);
}

export async function createSession(userId: string): Promise<{ token: string; expires: Date }> {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await getPool().query(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)`, [
    hashToken(token),
    userId,
    expires,
  ]);
  return { token, expires };
}

export function setSessionCookie(res: Response, token: string, expires: Date) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.COOKIE_SECURE,
    expires,
    path: "/",
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return undefined;
}

export interface AuthedRequest extends Request {
  userId: string;
  userEmail: string;
}

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return next(new HttpError(401, "Please sign in.", "unauthenticated"));
  const { rows } = await getPool().query<{ user_id: string; email: string }>(
    `select s.user_id, u.email from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now()`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row) return next(new HttpError(401, "Your session has expired. Please sign in again.", "unauthenticated"));
  (req as AuthedRequest).userId = row.user_id;
  (req as AuthedRequest).userEmail = row.email;
  next();
}

/**
 * CSRF defence for cookie-authenticated, state-changing requests: browsers
 * always send Origin on cross-site POST/PUT/PATCH/DELETE, so reject any that
 * come from an origin other than ours. (SameSite=Lax already blocks most.)
 */
export function checkOrigin(allowed: string[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (!origin) return next(); // non-browser client (curl, tests)
    const host = req.headers["x-forwarded-host"] ?? req.headers.host;
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      return next(new HttpError(403, "Bad origin.", "bad_origin"));
    }
    if (originHost === host || allowed.includes(origin)) return next();
    next(new HttpError(403, "Cross-site request blocked.", "bad_origin"));
  };
}
