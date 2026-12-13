import { describe, expect, it } from "vitest";
import { z } from "zod";
import { jsonSchemaFor, LlmRefusalError, LlmUnavailableError, openAiCompatible, parseJsonReply } from "../src/rag/llm.js";
import { ModelAnswerSchema } from "../src/rag/answer.js";
import { OverviewSchema } from "../src/ingest/overview.js";

const Schema = z.object({ status: z.enum(["answered", "not_found"]), note: z.string().nullable() });
const req = { system: "SYSTEM", user: "QUESTION", schema: Schema };

interface Call {
  url: string;
  headers: Record<string, string>;
  body: { model: string; messages: { role: string; content: string }[]; response_format: { type: string } };
}

/** A fake fetch that replays canned responses and records what was sent. */
function fakeFetch(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    const next = responses.shift();
    if (!next) throw new Error("no more fake responses");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fn, calls };
}

const reply = (content: string, finish_reason = "stop") =>
  new Response(JSON.stringify({ choices: [{ finish_reason, message: { content } }] }), { status: 200 });

const make = (fetchFn: typeof fetch, over: Partial<Parameters<typeof openAiCompatible>[0]> = {}) =>
  openAiCompatible({ baseUrl: "https://ai.example/v1/", apiKey: "test-key", model: "free-model", fetchFn, ...over });

describe("OpenAI-compatible provider", () => {
  it("asks for json_schema output and returns the validated object", async () => {
    const { fn, calls } = fakeFetch([reply('{"status":"answered","note":null}')]);
    await expect(make(fn)(req)).resolves.toEqual({ status: "answered", note: null });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://ai.example/v1/chat/completions");
    expect(calls[0]!.headers.authorization).toBe("Bearer test-key");
    expect(calls[0]!.body.model).toBe("free-model");
    expect(calls[0]!.body.response_format.type).toBe("json_schema");
    expect(calls[0]!.body.messages.map((m) => m.role)).toEqual(["system", "user"]);
  });

  it("falls back to JSON mode with the schema in the prompt when json_schema is rejected", async () => {
    const { fn, calls } = fakeFetch([
      new Response("response_format json_schema not supported", { status: 400 }),
      reply('Here you go:\n```json\n{"status":"not_found","note":"nothing"}\n```'),
    ]);
    await expect(make(fn)(req)).resolves.toEqual({ status: "not_found", note: "nothing" });
    expect(calls[1]!.body.response_format.type).toBe("json_object");
    expect(calls[1]!.body.messages[0]!.content).toContain('"status"');
  });

  it("retries one malformed reply, then gives up with a clear message", async () => {
    const once = fakeFetch([reply("not json"), reply('{"status":"answered","note":"ok"}')]);
    await expect(make(once.fn)(req)).resolves.toEqual({ status: "answered", note: "ok" });

    const twice = fakeFetch([reply('{"status":"maybe"}'), reply("still not json")]);
    await expect(make(twice.fn)(req)).rejects.toThrow(/expected format/);
  });

  it("explains quota, key and model problems in plain words", async () => {
    const cases: [number, RegExp][] = [
      [429, /quota is used up/],
      [401, /rejected the API key/],
      [404, /doesn't offer the model "free-model"/],
      [503, /having problems/],
    ];
    for (const [status, message] of cases) {
      const { fn } = fakeFetch([new Response("{}", { status })]);
      const err = await make(fn)(req).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LlmUnavailableError);
      expect((err as Error).message).toMatch(message);
    }
  });

  it("recognises a bad key reported as a plain 400", async () => {
    const { fn, calls } = fakeFetch([new Response('[{"error":{"code":400,"message":"API key not valid."}}]', { status: 400 })]);
    await expect(make(fn)(req)).rejects.toThrow(/rejected the API key/);
    expect(calls).toHaveLength(1);
  });

  it("reports unreachable services and missing configuration", async () => {
    const { fn } = fakeFetch([new TypeError("fetch failed")]);
    await expect(make(fn)(req)).rejects.toThrow(/Couldn't reach/);
    await expect(make(fn, { apiKey: undefined })(req)).rejects.toThrow(/set LLM_API_KEY/);
    await expect(make(fn, { baseUrl: undefined })(req)).rejects.toThrow(/LLM_BASE_URL/);
  });

  it("treats a content filter stop as a refusal and a cut-off reply as an error", async () => {
    const filtered = fakeFetch([reply("", "content_filter")]);
    await expect(make(filtered.fn)(req)).rejects.toBeInstanceOf(LlmRefusalError);
    const cut = fakeFetch([reply('{"status":', "length")]);
    await expect(make(cut.fn)(req)).rejects.toThrow(/cut off/);
  });

  it("turns the app's real answer and overview schemas into plain JSON Schema", () => {
    for (const schema of [ModelAnswerSchema, OverviewSchema]) {
      const js = jsonSchemaFor(schema);
      expect(js.$schema).toBeUndefined();
      expect(js.type).toBe("object");
      expect(Object.keys(js.properties as object).length).toBeGreaterThan(2);
    }
  });

  it("parses JSON wrapped in prose or fences, and rejects garbage", () => {
    expect(parseJsonReply('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonReply("nothing here")).toBeUndefined();
    expect(parseJsonReply("{broken")).toBeUndefined();
  });
});
