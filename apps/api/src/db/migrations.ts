/**
 * Schema migrations, applied in order and recorded in schema_migrations.
 * Never edit a migration that has shipped: add a new one.
 *
 * Privacy model: every table holding user content carries user_id and has
 * row-level security. Request handlers only touch those tables through
 * withUser(), which switches to the non-privileged docqa_rls role and sets
 * app.user_id for the transaction, so a query that forgets its WHERE user_id
 * clause still cannot see another user's rows.
 */
export const migrations: { id: string; sql: string }[] = [
  {
    id: "001_init",
    sql: /* sql */ `
create extension if not exists vector;

create or replace function app_current_user() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;

create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  password_hash text not null,
  created_at timestamptz not null default now()
);
create unique index users_email_key on users (lower(email));

create table sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user_idx on sessions (user_id);

-- A document is the logical thing the user thinks about ("Lease agreement").
-- Each upload of it is a version; exactly one version is current.
create table documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index documents_user_idx on documents (user_id);

create table document_versions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  version_no int not null,
  filename text not null,
  mime_type text not null,
  size_bytes int not null,
  sha256 text not null,
  file_data bytea,
  status text not null default 'queued'
    check (status in ('queued', 'processing', 'ready', 'failed')),
  progress text,
  error text,
  page_count int,
  pages_without_text int[] not null default '{}',
  is_current boolean not null default false,
  overview jsonb,
  flags jsonb not null default '[]',
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (document_id, version_no)
);
create unique index document_versions_one_current on document_versions (document_id) where is_current;
create index document_versions_user_idx on document_versions (user_id);

create table chunks (
  id uuid primary key default gen_random_uuid(),
  version_id uuid not null references document_versions(id) on delete cascade,
  document_id uuid not null references documents(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  ord int not null,
  page_start int,
  page_end int,
  heading text,
  content text not null,
  embedding vector(384),
  tsv tsvector generated always as (
    to_tsvector('english', coalesce(heading, '') || ' ' || content)
  ) stored
);
-- No ANN index on purpose: an HNSW scan returns the global nearest neighbours
-- and *then* filters by user, which silently drops results for users with few
-- chunks. An exact scan over one user's chunks is correct and fast enough at
-- this size. See README "Trade-offs".
create index chunks_user_version_idx on chunks (user_id, version_id);
create index chunks_tsv_idx on chunks using gin (tsv);

-- Worker queue. No RLS: only the ingestion worker reads it, and it then
-- does all content work inside withUser(job.user_id).
create table ingest_jobs (
  version_id uuid primary key references document_versions(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  attempts int not null default 0,
  locked_at timestamptz,
  created_at timestamptz not null default now()
);

create table conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index conversations_user_idx on conversations (user_id, updated_at desc);

create table messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text,
  answer jsonb,
  redacted_at timestamptz,
  created_at timestamptz not null default now()
);
create index messages_conversation_idx on messages (conversation_id, created_at);

-- Which document versions an answer drew on. Used to redact answers when a
-- document is deleted and to flag answers whose source was superseded.
create table message_sources (
  message_id uuid not null references messages(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  document_id uuid not null,
  version_id uuid not null,
  primary key (message_id, version_id)
);
create index message_sources_doc_idx on message_sources (user_id, document_id);

do $$
declare t text;
begin
  foreach t in array array['documents','document_versions','chunks','conversations','messages','message_sources'] loop
    execute format('alter table %I enable row level security', t);
    execute format(
      'create policy owner_only on %I using (user_id = app_current_user()) with check (user_id = app_current_user())', t);
  end loop;
end $$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'docqa_rls') then
    create role docqa_rls nologin;
  end if;
end $$;
grant docqa_rls to current_user;
grant usage on schema public to docqa_rls;
grant select, insert, update, delete
  on documents, document_versions, chunks, conversations, messages, message_sources
  to docqa_rls;
grant execute on function app_current_user() to docqa_rls;
-- Upload handlers enqueue work as the scoped role; they never read the queue.
grant insert on ingest_jobs to docqa_rls;
`,
  },
];
