/**
 * Download the embedding model into DATA_DIR/model-cache ahead of time.
 * Run at build time on hosts whose disk is wiped on restart (Render free),
 * so a cold start doesn't re-download ~130 MB before the first upload.
 */
import { embedQuery } from "./rag/embed.js";

const started = Date.now();
const v = await embedQuery("warm up");
console.log(`[prefetch] embedding model ready (${v.length} dimensions) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exit(0);
