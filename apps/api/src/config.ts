import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().default(4000),
  /** Interface to bind. The API is meant to sit behind the web app's /api proxy, so it defaults to loopback. */
  HOST: z.string().default("127.0.0.1"),
  /** Postgres connection string (Neon, Supabase, ...). If unset, an embedded PGlite database in DATA_DIR is used. */
  DATABASE_URL: z.string().optional(),
  DATA_DIR: z.string().default(".data"),
  /** Comma-separated origins allowed to call the API directly (the web app normally proxies through /api). */
  CORS_ORIGINS: z.string().default(""),
  /**
   * Which proxies to trust for the client IP (used by the sign-in rate limit).
   * "loopback" when the web app proxies from the same machine; a number of hops
   * when hosted behind other proxies (e.g. 2 for Vercel -> Render).
   */
  TRUST_PROXY: z
    .string()
    .default("loopback")
    .transform((v): string | number | boolean => (v === "true" ? true : v === "false" ? false : /^\d+$/.test(v) ? Number(v) : v)),
  /**
   * Which free AI service answers questions and writes overviews.
   * - gemini: Google Gemini free tier (key from aistudio.google.com/apikey).
   * - groq: Groq free tier (key from console.groq.com/keys).
   * - openai-compatible: any other service with an OpenAI-style API (set LLM_BASE_URL and LLM_MODEL too).
   */
  LLM_PROVIDER: z.enum(["gemini", "groq", "openai-compatible"]).default("gemini"),
  LLM_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().optional(),
  LLM_BASE_URL: z.string().url().optional(),
  /** Cap on document text sent for an overview. Free tiers have small per-minute token limits. */
  LLM_MAX_INPUT_CHARS: z.coerce.number().int().positive().optional(),
  EMBEDDING_MODEL: z.string().default("Xenova/bge-small-en-v1.5"),
  MAX_UPLOAD_MB: z.coerce.number().default(30),
  MAX_PAGES: z.coerce.number().int().default(1500),
  /** Set to "true" when served over HTTPS so cookies get the Secure flag. */
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === "true"),
});

export type Config = z.infer<typeof schema>;
export const config: Config = schema.parse(process.env);
