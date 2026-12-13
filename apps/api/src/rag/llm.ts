import { z } from "zod";
import { config } from "../config.js";

export class LlmUnavailableError extends Error {}
export class LlmRefusalError extends Error {}

export interface StructuredRequest<S extends z.ZodType> {
  system: string;
  user: string;
  schema: S;
  maxTokens?: number;
}

/**
 * One structured-output call to the configured AI service. The response is
 * validated against the zod schema; anything that doesn't parse is treated as
 * a failure, never passed through.
 */
export type StructuredFn = <S extends z.ZodType>(req: StructuredRequest<S>) => Promise<z.infer<S>>;

// ---------------------------------------------------------------------------
// Provider settings

type Provider = (typeof config)["LLM_PROVIDER"];

/** Defaults for the free providers. Free tiers change often: LLM_MODEL / LLM_BASE_URL override these. */
const PRESETS: Record<Provider, { label: string; baseUrl?: string; model?: string; maxInputChars: number }> = {
  gemini: {
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.8-flash",
    maxInputChars: 120_000,
  },
  groq: {
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    // Groq's free tier allows only a few thousand tokens per minute.
    maxInputChars: 16_000,
  },
  "openai-compatible": { label: "the AI service", maxInputChars: 40_000 },
};

export interface LlmSettings {
  provider: Provider;
  label: string;
  model: string | undefined;
  baseUrl: string | undefined;
  /** How much document text to send at most for an overview. */
  maxInputChars: number;
}

export function llmSettings(): LlmSettings {
  const provider = config.LLM_PROVIDER;
  const p = PRESETS[provider];
  return {
    provider,
    label: p.label,
    model: config.LLM_MODEL ?? p.model,
    baseUrl: config.LLM_BASE_URL ?? p.baseUrl,
    maxInputChars: config.LLM_MAX_INPUT_CHARS ?? p.maxInputChars,
  };
}

/** What is missing from the AI configuration, in words for the startup log; null if it looks complete. */
export function llmSetupProblem(): string | null {
  const s = llmSettings();
  const missing = [!config.LLM_API_KEY && "LLM_API_KEY", !s.baseUrl && "LLM_BASE_URL", !s.model && "LLM_MODEL"].filter(Boolean);
  return missing.length ? `LLM_PROVIDER is ${s.provider} but ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} not set.` : null;
}

// ---------------------------------------------------------------------------
// OpenAI-compatible Chat Completions (Gemini, Groq, and others with free tiers)

export interface OpenAiCompatibleOptions {
  baseUrl: string | undefined;
  apiKey: string | undefined;
  model: string | undefined;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/** JSON Schema for a zod schema, without the `$schema` marker some services reject. */
export function jsonSchemaFor(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}

/** Pull a JSON object out of a reply, tolerating ```json fences or a sentence around it. */
export function parseJsonReply(text: string | null | undefined): unknown {
  if (!text) return undefined;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

function errorForStatus(status: number, model: string): Error {
  if (status === 401 || status === 403) return new LlmUnavailableError("The AI service rejected the API key (check LLM_API_KEY).");
  if (status === 404) return new LlmUnavailableError(`The AI service doesn't offer the model "${model}" (check LLM_MODEL).`);
  if (status === 413) return new LlmUnavailableError("This request is larger than the AI service allows on its current plan.");
  if (status === 429) {
    return new LlmUnavailableError("The free AI quota is used up for now. Try again in a minute, or tomorrow if the daily limit was reached.");
  }
  if (status >= 500) return new LlmUnavailableError("The AI service is having problems. Please try again shortly.");
  return new LlmUnavailableError(`The AI service returned an error (${status}).`);
}

interface ChatCompletion {
  choices?: { finish_reason?: string | null; message?: { content?: string | null; refusal?: string | null } }[];
}

/**
 * Structured output over the OpenAI-style /chat/completions API.
 *
 * Asks for `response_format: json_schema` first. Services that reject that get
 * plain JSON mode with the schema spelled out in the system prompt instead.
 * Either way the reply is checked with zod; one malformed reply is retried,
 * a second one is reported as unavailable.
 */
export function openAiCompatible(opts: OpenAiCompatibleOptions): StructuredFn {
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  return async (req) => {
    if (!opts.apiKey) throw new LlmUnavailableError("The AI service isn't configured: set LLM_API_KEY in the .env file (a free Gemini key comes from aistudio.google.com/apikey).");
    if (!opts.baseUrl || !opts.model) throw new LlmUnavailableError("The AI service isn't configured (set LLM_BASE_URL and LLM_MODEL).");
    const model = opts.model;
    const url = `${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const schema = jsonSchemaFor(req.schema);
    let mode: "json_schema" | "json_object" = "json_schema";
    let badReplies = 0;

    for (;;) {
      const system =
        mode === "json_schema"
          ? req.system
          : `${req.system}\n\nReply with one JSON object and nothing else. It must match this JSON Schema:\n${JSON.stringify(schema)}`;
      const body = {
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: req.user },
        ],
        temperature: 0,
        max_tokens: req.maxTokens ?? 8000,
        response_format:
          mode === "json_schema" ? { type: "json_schema", json_schema: { name: "response", schema } } : { type: "json_object" },
      };

      let res: Response;
      try {
        res = await fetchFn(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
        throw new LlmUnavailableError(timedOut ? "The AI service took too long to reply. Please try again." : "Couldn't reach the AI service.");
      }

      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        // Some services (Google among them) report a bad key as a plain 400.
        if (/api[ _-]?key/i.test(detail) && res.status < 500) throw errorForStatus(401, model);
        // Some services don't support json_schema (or this schema): fall back to JSON mode once.
        if ((res.status === 400 || res.status === 422) && mode === "json_schema") {
          mode = "json_object";
          continue;
        }
        console.warn(`[llm] ${url} returned ${res.status}: ${detail}`);
        throw errorForStatus(res.status, model);
      }

      const data = (await res.json().catch(() => ({}))) as ChatCompletion;
      const choice = data.choices?.[0];
      if (choice?.finish_reason === "content_filter" || choice?.message?.refusal) {
        throw new LlmRefusalError("The model declined to answer this request.");
      }
      if (choice?.finish_reason === "length") throw new Error("Model output was cut off");

      const parsed = req.schema.safeParse(parseJsonReply(choice?.message?.content));
      if (parsed.success) return parsed.data;
      if (++badReplies >= 2) {
        throw new LlmUnavailableError("The AI model's reply wasn't in the expected format. Please try again.");
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Dispatch

let compat: StructuredFn | null = null;

export const structured: StructuredFn = (req) => {
  const s = llmSettings();
  compat ??= openAiCompatible({ baseUrl: s.baseUrl, apiKey: config.LLM_API_KEY, model: s.model });
  return compat(req);
};

// Test seam: tests swap the model call for a deterministic fake.
let impl: StructuredFn = structured;
export const callModel: StructuredFn = (req) => impl(req);
export function setModelForTests(fn: StructuredFn | null) {
  impl = fn ?? structured;
}
