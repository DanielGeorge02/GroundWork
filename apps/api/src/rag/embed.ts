import path from "node:path";
import { config } from "../config.js";

/**
 * Embeddings run locally (bge-small-en-v1.5 via ONNX), so document text is
 * never sent to a third party just to be indexed. The model (~130 MB) is
 * downloaded once on first use into DATA_DIR/model-cache.
 */
export const EMBEDDING_DIM = 384;
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

type Embedder = (texts: string[]) => Promise<number[][]>;

let pipe: Promise<(t: string[], o: object) => Promise<{ tolist(): number[][] }>> | null = null;

async function loadPipeline() {
  const { pipeline, env } = await import("@huggingface/transformers");
  env.cacheDir = path.resolve(config.DATA_DIR, "model-cache");
  env.allowLocalModels = false;
  // 8-bit model: ~1/4 the size of fp32, faster on small CPUs, and its vectors are
  // ~0.997 cosine-similar to fp32. Keeps the API under 512 MB RAM on free hosts.
  const p = await pipeline("feature-extraction", config.EMBEDDING_MODEL, { dtype: "q8" });
  return p as unknown as (t: string[], o: object) => Promise<{ tolist(): number[][] }>;
}

const localEmbed: Embedder = async (texts) => {
  pipe ??= loadPipeline().catch((e) => {
    pipe = null;
    throw e;
  });
  const fe = await pipe;
  const out: number[][] = [];
  // Small batches: memory grows with batch size (16 at a time peaked at ~730 MB),
  // while speed barely changes.
  for (let i = 0; i < texts.length; i += 2) {
    const res = await fe(texts.slice(i, i + 2), { pooling: "cls", normalize: true });
    out.push(...res.tolist());
  }
  return out;
};

let impl: Embedder = localEmbed;
export function setEmbedderForTests(fn: Embedder | null) {
  impl = fn ?? localEmbed;
}

export function embedPassages(texts: string[]): Promise<number[][]> {
  return impl(texts.map((t) => t.slice(0, 2000)));
}

export async function embedQuery(q: string): Promise<number[]> {
  const [v] = await impl([QUERY_PREFIX + q.slice(0, 1000)]);
  return v!;
}

/** Warm the model in the background so the first upload isn't slow. */
export function warmEmbedder() {
  embedQuery("warm up").catch((e) => console.warn("[embed] model not loaded yet:", (e as Error).message));
}

export function toPgVector(v: number[]): string {
  return `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(6) : "0")).join(",")}]`;
}
