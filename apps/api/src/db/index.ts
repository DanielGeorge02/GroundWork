import path from "node:path";
import fs from "node:fs";
import pg from "pg";
import { migrations } from "./migrations.js";

export type Tx = pg.PoolClient;

let pool: pg.Pool | null = null;
let closeEmbedded: (() => Promise<void>) | null = null;

/**
 * Connect to Postgres. With DATABASE_URL (e.g. Neon) we use a normal pool;
 * otherwise an embedded PGlite database (real Postgres compiled to WASM, with
 * pgvector) stored under dataDir, so the app runs with zero infrastructure.
 * Both paths go through node-postgres, so the rest of the code is identical.
 */
export async function initDb(opts: { databaseUrl?: string; dataDir: string }): Promise<pg.Pool> {
  if (pool) return pool;
  if (opts.databaseUrl) {
    pool = new pg.Pool({ connectionString: opts.databaseUrl, max: 10 });
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const { vector } = await import("@electric-sql/pglite-pgvector");
    const { createPgConfig } = await import("@electric-sql/pglite/node-postgres");
    let dir = "memory://";
    if (opts.dataDir !== ":memory:") {
      dir = path.resolve(opts.dataDir, "pgdata");
      fs.mkdirSync(dir, { recursive: true });
    }
    const lite = await PGlite.create(dir, { extensions: { vector } });
    pool = new pg.Pool(createPgConfig(lite) as unknown as pg.PoolConfig);
    closeEmbedded = () => lite.close();
  }
  await migrate(pool);
  return pool;
}

export function getPool(): pg.Pool {
  if (!pool) throw new Error("Database not initialised");
  return pool;
}

export async function closeDb(): Promise<void> {
  if (pool) await pool.end();
  if (closeEmbedded) await closeEmbedded();
  pool = null;
  closeEmbedded = null;
}

async function migrate(p: pg.Pool): Promise<void> {
  await p.query(`create table if not exists schema_migrations (id text primary key, applied_at timestamptz not null default now())`);
  const done = new Set((await p.query<{ id: string }>(`select id from schema_migrations`)).rows.map((r) => r.id));
  for (const m of migrations) {
    if (done.has(m.id)) continue;
    const c = await p.connect();
    try {
      await c.query("begin");
      await c.query(m.sql);
      await c.query(`insert into schema_migrations (id) values ($1)`, [m.id]);
      await c.query("commit");
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
  }
}

/** Run fn in a transaction with the privileged (owner) role. Only for tables without user content RLS. */
export async function withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const c = await getPool().connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Run fn in a transaction scoped to one user: row-level security limits every
 * query on user-content tables to that user's rows. Keep these short — never
 * call the LLM or the embedder while holding one.
 */
export async function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withTx(async (tx) => {
    await tx.query("set local role docqa_rls");
    await tx.query("select set_config('app.user_id', $1, true)", [userId]);
    return fn(tx);
  });
}
