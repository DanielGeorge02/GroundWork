import type { NextFunction, Request, Response } from "express";
import { z } from "zod";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = "error",
  ) {
    super(message);
  }
}

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new HttpError(400, first ? `${first.path.join(".") || "input"}: ${first.message}` : "Invalid input", "invalid_input");
  }
  return r.data;
}

export const uuidParam = z.string().uuid();

/** Error handler that never echoes internals (or document content) to the client or the log. */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  const e = err as { code?: string; message?: string; status?: number; type?: string };
  if (e?.code === "LIMIT_FILE_SIZE") {
    res.status(413).json({ error: "File is too large.", code: "too_large" });
    return;
  }
  if (e?.type === "entity.too.large") {
    res.status(413).json({ error: "Request is too large.", code: "too_large" });
    return;
  }
  console.error("[error]", e?.code ?? "", e?.message?.slice(0, 300));
  res.status(500).json({ error: "Something went wrong on our side.", code: "internal" });
}
