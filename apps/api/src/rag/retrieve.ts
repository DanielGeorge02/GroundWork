import type { Tx } from "../db/index.js";
import { toPgVector } from "./embed.js";

export interface Passage {
  chunkId: string;
  documentId: string;
  versionId: string;
  title: string;
  versionNo: number;
  ord: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  content: string;
  score: number;
}

/**
 * Hybrid search over the user's *current* document versions only:
 * semantic (pgvector cosine) + keyword (Postgres full text, OR of the
 * question's terms), merged with reciprocal-rank fusion. Keyword search
 * catches exact terms embeddings blur (clause numbers, product codes, names);
 * embeddings catch paraphrases.
 *
 * Must run inside withUser(): RLS limits rows to the user, and we filter by
 * user_id explicitly as well.
 */
export async function retrieve(
  tx: Tx,
  userId: string,
  query: string,
  queryVec: number[],
  opts: { documentIds?: string[]; limit?: number } = {},
): Promise<Passage[]> {
  const limit = opts.limit ?? 8;
  const docFilter = opts.documentIds?.length ? opts.documentIds : null;
  const { rows } = await tx.query(
    `with eligible as (
       select c.id, c.embedding, c.tsv from chunks c
       join document_versions v on v.id = c.version_id and v.is_current and v.status = 'ready'
       where c.user_id = $1 and ($4::uuid[] is null or c.document_id = any($4::uuid[]))
     ),
     q as (
       select to_tsquery('simple', coalesce(nullif(array_to_string(tsvector_to_array(to_tsvector('english', $3)), ' | '), ''), '___')) as tsq
     ),
     vec as (
       select id, row_number() over (order by embedding <=> $2::vector) as r
       from eligible order by embedding <=> $2::vector limit 40
     ),
     kw as (
       select e.id, row_number() over (order by ts_rank_cd(e.tsv, q.tsq) desc) as r
       from eligible e, q where e.tsv @@ q.tsq
       order by ts_rank_cd(e.tsv, q.tsq) desc limit 40
     ),
     fused as (
       select id, sum(1.0 / (60 + r)) as score from (select id, r from vec union all select id, r from kw) u group by id
     )
     select c.id as chunk_id, c.document_id, c.version_id, d.title, v.version_no, c.ord, c.page_start, c.page_end,
            c.heading, c.content, f.score
     from fused f
     join chunks c on c.id = f.id
     join document_versions v on v.id = c.version_id
     join documents d on d.id = c.document_id
     order by f.score desc
     limit $5`,
    [userId, toPgVector(queryVec), query, docFilter, limit],
  );
  const hits: Passage[] = rows.map(toPassage);

  // Add the chunk right after each of the top hits: answers often continue
  // past a chunk boundary (a table's next rows, a clause's exceptions).
  const have = new Set(hits.map((h) => h.chunkId));
  const want = hits.slice(0, 3);
  if (want.length) {
    const { rows: next } = await tx.query(
      `select c.id as chunk_id, c.document_id, c.version_id, d.title, v.version_no, c.ord, c.page_start, c.page_end,
              c.heading, c.content, 0 as score
       from chunks c join document_versions v on v.id = c.version_id join documents d on d.id = c.document_id
       where c.user_id = $1 and (c.version_id, c.ord) in (select * from unnest($2::uuid[], $3::int[]))`,
      [userId, want.map((h) => h.versionId), want.map((h) => h.ord + 1)],
    );
    for (const r of next) if (!have.has(r.chunk_id)) hits.push(toPassage(r));
  }
  // Present passages in document order so the model reads them coherently.
  return hits.sort((a, b) => (a.documentId === b.documentId ? a.ord - b.ord : b.score - a.score));
}

function toPassage(r: Record<string, unknown>): Passage {
  return {
    chunkId: r.chunk_id as string,
    documentId: r.document_id as string,
    versionId: r.version_id as string,
    title: r.title as string,
    versionNo: r.version_no as number,
    ord: r.ord as number,
    pageStart: (r.page_start as number | null) ?? null,
    pageEnd: (r.page_end as number | null) ?? null,
    heading: (r.heading as string | null) ?? null,
    content: r.content as string,
    score: Number(r.score),
  };
}
