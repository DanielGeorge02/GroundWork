import { createApp } from "./app.js";
import { config } from "./config.js";
import { closeDb, initDb } from "./db/index.js";
import { startWorker, stopWorker } from "./ingest/worker.js";
import { warmEmbedder } from "./rag/embed.js";
import { llmSettings, llmSetupProblem } from "./rag/llm.js";

async function main() {
  await initDb({ databaseUrl: config.DATABASE_URL, dataDir: config.DATA_DIR });
  console.log(config.DATABASE_URL ? "[db] connected to Postgres" : `[db] using embedded Postgres in ${config.DATA_DIR}/pgdata`);
  const llm = llmSettings();
  console.log(`[llm] using ${llm.label} (${llm.model ?? "no model set"})`);
  const problem = llmSetupProblem();
  if (problem) console.warn(`[llm] ${problem} Uploads will still be indexed.`);
  const app = createApp();
  const server = app.listen(config.PORT, config.HOST, () => console.log(`[api] listening on http://${config.HOST}:${config.PORT}`));
  startWorker();
  warmEmbedder();

  const shutdown = async () => {
    stopWorker();
    server.close();
    await closeDb();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
