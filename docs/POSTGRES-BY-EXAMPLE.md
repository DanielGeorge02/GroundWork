# Postgres by example

Every Postgres idea used in this project, with SQL you can run yourself and the result you should see. It is for someone who has never used Postgres.

- **Part A** builds a small practice area called `learn`, completely separate from the app's tables, and deletes it at the end. You can't break the app here.
- **Part B** only *reads* the app's real tables, to see the same ideas in your own data.
- **Part C** shows where the app's TypeScript code does each of these things.

## How to run the examples

1. Open the Neon console → your project → **SQL Editor** (left menu).
2. Check the branch selector at the top shows your branch.
3. Paste **one code block at a time** and click **Run**. Blocks that start with `begin;` must be run as a whole block.
4. Lines starting with `--` are comments; Postgres ignores them. `-- →` lines show what you should see.

IDs made with `gen_random_uuid()` and times made with `now()` will differ on your screen; everything else should match.

---

# Part A: Learn by building

## Lesson 1. Schema, table, columns and types

A **schema** is a folder for tables. A **table** has named **columns**, and every column has a **type**.

```sql
create schema learn;

create table learn.people (
  id         uuid        primary key default gen_random_uuid(),
  email      text        not null,
  age        int         check (age >= 0),
  is_active  boolean     not null default true,
  created_at timestamptz not null default now()
);
```

What each part means:

| Part | Meaning |
|---|---|
| `learn.people` | Table `people` inside schema `learn` |
| `uuid` | A random unique ID like `5b0c…-…` |
| `primary key` | This column identifies each row: never empty, never repeated |
| `default gen_random_uuid()` | If you don't give an id, Postgres makes one |
| `text`, `int`, `boolean`, `timestamptz` | Text, whole number, true/false, date-time with time zone |
| `not null` | A value is required |
| `check (age >= 0)` | A rule every value must pass |
| `default now()` | The current time if none is given |

The app's `users` table is built the same way (`apps/api/src/db/migrations.ts`).

## Lesson 2. INSERT: adding rows (and `RETURNING`)

```sql
insert into learn.people (email, age)
values ('asha@example.com', 29),
       ('ravi@example.com', 34),
       ('meera@example.com', null)
returning email, age, is_active;
-- → email              | age  | is_active
-- → asha@example.com   | 29   | true
-- → ravi@example.com   | 34   | true
-- → meera@example.com  | null | true
```

We only gave `email` and `age`; `id`, `is_active` and `created_at` came from their **defaults**. `returning` sends back the new rows. The app uses it to get the id of a document it just created.

## Lesson 3. SELECT: reading rows

```sql
select email, age
from learn.people
where age > 30          -- only rows matching the condition
order by email          -- sort A→Z (add "desc" for Z→A)
limit 10;               -- at most 10 rows
-- → email            | age
-- → ravi@example.com | 34
```

```sql
select count(*) as people, avg(age) as average_age from learn.people;
-- → people | average_age
-- → 3      | 31.5000000000000000
```

`count(*)` counts rows. `avg(age)` ignores Meera's missing (null) age, which is why it's 31.5, not 21.

## Lesson 4. NULL: "no value"

```sql
select null = null      as "null = null",
       null is null     as "null is null",
       coalesce(null, 'fallback') as coalesce;
-- → null = null | null is null | coalesce
-- → null        | true         | fallback
```

NULL means "unknown", so even `null = null` is unknown, not true. Always test with `is null` / `is not null`. `coalesce(a, b)` gives the first value that isn't null.

```sql
select email from learn.people where age is null;
-- → meera@example.com
```

## Lesson 5. UPDATE and DELETE

```sql
update learn.people set age = 41 where email = 'meera@example.com'
returning email, age;
-- → meera@example.com | 41
```

> ⚠️ Always write a `where`. `update learn.people set age = 41` with no `where` changes **every** row. The same goes for `delete`.

## Lesson 6. Constraints: rules Postgres enforces itself

Each block below is **meant to fail**. Read the error: it names the rule that stopped it.

**NOT NULL**
```sql
insert into learn.people (email) values (null);
-- → ERROR: null value in column "email" of relation "people" violates not-null constraint
```

**CHECK**
```sql
insert into learn.people (email, age) values ('kid@example.com', -5);
-- → ERROR: new row for relation "people" violates check constraint "people_age_check"
```

**UNIQUE (case-insensitive)**: first add the rule, then break it.
```sql
create unique index people_email_key on learn.people (lower(email));
```
```sql
insert into learn.people (email) values ('ASHA@example.com');
-- → ERROR: duplicate key value violates unique constraint "people_email_key"
```

The index is on `lower(email)`, so `ASHA@…` and `asha@…` count as the same. The app's `users_email_key` is exactly this.

## Lesson 7. Foreign keys, JOIN and CASCADE

A **foreign key** says "this column must point to a real row in another table".

```sql
create table learn.notes (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references learn.people(id) on delete cascade,
  title      text not null,
  body       text not null,
  tags       text[] not null default '{}',
  meta       jsonb  not null default '{}',
  created_at timestamptz not null default now()
);
```

- `references learn.people(id)`: `person_id` must be an existing person's `id`.
- `on delete cascade`: when a person is deleted, their notes are deleted too.
- `text[]` is a list of texts; `jsonb` is structured JSON (lessons 8–9).

Add notes. `insert … select` finds the person's id for us:

```sql
insert into learn.notes (person_id, title, body, tags, meta)
select id, 'Lease agreement',
       'The tenant pays rent monthly. Late fees are charged after the 5th day.',
       '{rent,deadline}',
       '{"pages": 12, "flags": [{"kind": "scanned", "pages": [11, 12]}]}'
from learn.people where email = 'asha@example.com';

insert into learn.notes (person_id, title, body, tags)
select id, 'Employee handbook', 'Annual leave is 24 days. Remote work needs manager approval.', '{policy}'
from learn.people where email = 'asha@example.com';

insert into learn.notes (person_id, title, body)
select id, 'Car insurance', 'The policy covers accidental damage and theft.'
from learn.people where email = 'ravi@example.com';
```

**Breaking the foreign key** (meant to fail):
```sql
insert into learn.notes (person_id, title, body)
values ('00000000-0000-0000-0000-000000000000', 'Orphan', 'No such person');
-- → ERROR: insert or update on table "notes" violates foreign key constraint "notes_person_id_fkey"
```

**JOIN**: combine each note with its owner:
```sql
select p.email, n.title
from learn.notes n
join learn.people p on p.id = n.person_id
order by p.email, n.title;
-- → asha@example.com | Employee handbook
-- → asha@example.com | Lease agreement
-- → ravi@example.com | Car insurance
```

`n` and `p` are short nicknames (aliases) for the tables. The app joins `chunks` → `document_versions` → `documents` the same way to show a passage with its document title.

**GROUP BY**: one row per group:
```sql
select p.email, count(n.id) as notes
from learn.people p
left join learn.notes n on n.person_id = p.id
group by p.email
order by p.email;
-- → asha@example.com  | 2
-- → meera@example.com | 0
-- → ravi@example.com  | 1
```

`left join` keeps people with no notes (Meera), counting 0.

**CASCADE**: delete Ravi and his note disappears with him:
```sql
delete from learn.people where email = 'ravi@example.com';
select count(*) as notes_left from learn.notes;
-- → notes_left
-- → 2
```

This is how deleting an account in the app removes all its documents, passages and chats in one statement.

## Lesson 8. Arrays

```sql
select title, tags, array_length(tags, 1) as how_many
from learn.notes
where 'rent' = any(tags);
-- → Lease agreement | {rent,deadline} | 2
```

`any(tags)` means "matches any element". The app's `pages_without_text` column is an array of page numbers like `{3,6}`.

## Lesson 9. JSONB: JSON inside a column

```sql
select title,
       meta ->> 'pages'                       as pages,        -- ->> gives text
       meta -> 'flags' -> 0 ->> 'kind'        as first_flag,   -- -> goes deeper; 0 = first item
       jsonb_array_length(meta -> 'flags')    as flag_count
from learn.notes
where meta ? 'flags';                                          -- ? = "has this key"
-- → Lease agreement | 12 | scanned | 1
```

```sql
select jsonb_pretty(meta) from learn.notes where title = 'Lease agreement';
-- → {
-- →     "flags": [
-- →         {
-- →             "kind": "scanned",
-- →             "pages": [
-- →                 11,
-- →                 12
-- →             ]
-- →         }
-- →     ],
-- →     "pages": 12
-- → }
```

The app stores the AI overview, warnings and every verified answer as `jsonb` (`overview`, `flags`, `answer`).

## Lesson 10. Transactions: all or nothing

Run this **whole block at once**:
```sql
begin;
delete from learn.notes;                                   -- delete everything…
select count(*) as inside_transaction from learn.notes;    -- → 0
rollback;                                                  -- …then undo it
select count(*) as after_rollback from learn.notes;        -- → 2
```

Between `begin` and `commit`/`rollback`, changes are provisional. `rollback` undoes them all; `commit` saves them all. Uploading a new version in the app does four steps in one transaction, so it can never stop halfway.

## Lesson 11. Indexes and EXPLAIN

An **index** is a shortcut for finding rows. `explain` shows how Postgres plans to run a query.

First add 10,000 people so an index is worth using:
```sql
insert into learn.people (email, age)
select 'user' || g || '@example.com', 20 + g % 50
from generate_series(1, 10000) as g;    -- generate_series makes the numbers 1..10000

analyze learn.people;                   -- refresh Postgres's statistics about the table
```

```sql
explain select * from learn.people where lower(email) = 'user42@example.com';
-- → Index Scan using people_email_key on people  (cost=… rows=1 …)
-- →   Index Cond: (lower(email) = 'user42@example.com'::text)
```

**Index Scan** means it jumped straight to the row. Now search by a column with no index:
```sql
explain select * from learn.people where age = 42;
-- → Seq Scan on people  (cost=… rows=… …)
-- →   Filter: (age = 42)
```

**Seq Scan** (sequential scan) means it read every row. Notice that `where email = '…'` (without `lower`) would *also* be a Seq Scan, because the index is on `lower(email)`; the query must match the index's expression. That's why the app's login query uses `where lower(email) = $1`.

## Lesson 12. Generated column and full-text search

```sql
select to_tsvector('english', 'The late fees are charged monthly');
-- → 'charg':5 'fee':3 'late':2 'month':6
```

`to_tsvector` keeps only meaningful words, reduces each to its root (`fees`→`fee`, `charged`→`charg`, `monthly`→`month`) and records its position. "The" and "are" are dropped as **stop words**.

A **generated column** is computed by Postgres. Add one, plus a **GIN** index for fast word search:
```sql
alter table learn.notes
  add column tsv tsvector generated always as (to_tsvector('english', title || ' ' || body)) stored;

create index notes_tsv_idx on learn.notes using gin (tsv);
```

Search: `|` means OR, `&` means AND, `@@` means "matches":
```sql
select title, ts_rank_cd(tsv, q) as rank
from learn.notes, to_tsquery('english', 'fee | leave') as q
where tsv @@ q
order by rank desc;
-- → Lease agreement   | 0.1
-- → Employee handbook | 0.1
```

The search word `fee` matched "fees" because both sides were reduced to roots. The app's `chunks.tsv` column and `chunks_tsv_idx` index are exactly this.

## Lesson 13. Vectors: searching by meaning (pgvector)

An **embedding** is a list of numbers describing meaning. Real ones have 384 numbers; here we use 3 so you can see them.

```sql
create table learn.items (
  label     text primary key,
  embedding vector(3)
);
insert into learn.items values
  ('cat',   '[0.9, 0.1, 0.0]'),
  ('kitten','[0.8, 0.2, 0.1]'),
  ('car',   '[0.0, 0.1, 0.9]');
```

`<=>` is **cosine distance**: 0 means the same direction (same meaning), larger means less alike.
```sql
select label, round((embedding <=> '[1, 0, 0]')::numeric, 3) as distance
from learn.items
order by embedding <=> '[1, 0, 0]';
-- → cat    | 0.006
-- → kitten | 0.037
-- → car    | 1.000
```

The "question" `[1, 0, 0]` is close to cat and kitten and far from car (1.000 means "nothing in common"). The app does the same with 384-number embeddings: `order by embedding <=> $2::vector`.

## Lesson 14. CTEs, ranks and Reciprocal Rank Fusion

A **CTE** (`with name as (…)`) is a named step inside one query. This is the app's result-merging method on toy data: two ranked lists, combined.

```sql
with by_meaning(id, r) as (values ('A', 1), ('B', 2), ('C', 3)),   -- meaning-search ranks
     by_words(id, r)   as (values ('B', 1), ('D', 2), ('A', 3)),   -- keyword-search ranks
     fused as (
       select id, sum(1.0 / (60 + r)) as score                      -- 1/(60+rank), added up
       from (select * from by_meaning union all select * from by_words) as both_lists
       group by id
     )
select id, round(score, 5) as score
from fused
order by score desc;
-- → B | 0.03252
-- → A | 0.03227
-- → D | 0.01613
-- → C | 0.01587
```

B is 2nd by meaning and 1st by words, so it wins overall. A is 1st and 3rd. `union all` stacks the two lists; `group by id` + `sum` adds each passage's points.

`row_number() over (order by …)` is how the app produces those ranks:
```sql
select title, row_number() over (order by created_at) as r
from learn.notes;
-- → Lease agreement   | 1
-- → Employee handbook | 2
```

## Lesson 15. Roles, GRANT and row-level security

A **role** is a database user. Set up a restricted role, like the app's `docqa_rls`:

```sql
create role learn_app nologin;                 -- nologin: can't connect directly, only be "switched to"
grant learn_app to current_user;               -- allow you to switch to it
grant usage on schema learn to learn_app;      -- may look inside the schema…
grant select, insert on learn.notes to learn_app;   -- …and read/add notes, nothing else
```

Turn on **row-level security** with a **policy**:
```sql
alter table learn.notes enable row level security;

create policy owner_only on learn.notes
  using      (person_id = nullif(current_setting('app.person_id', true), '')::uuid)
  with check (person_id = nullif(current_setting('app.person_id', true), '')::uuid);
```

- `using (…)`: which existing rows the role can **see** (and update or delete).
- `with check (…)`: which rows it may **write**.
- `current_setting('app.person_id', true)`: reads a setting we'll put in place per transaction. `true` means "no error if it isn't set".

**See it work.** Run the whole block at once:
```sql
begin;
select set_config('app.person_id',
       (select id::text from learn.people where email = 'asha@example.com'), true);  -- "this is Asha"
set local role learn_app;                                                          -- become the restricted role
select current_user, title from learn.notes;                                       -- only Asha's notes
rollback;
-- → (first result: the id that was set)
-- → learn_app | Lease agreement
-- → learn_app | Employee handbook
```

**Without a person set, nothing is visible:**
```sql
begin;
set local role learn_app;
select count(*) as visible from learn.notes;
rollback;
-- → visible
-- → 0
```

**Writing someone else's row is refused** (meant to fail):
```sql
begin;
select set_config('app.person_id',
       (select id::text from learn.people where email = 'asha@example.com'), true);
set local role learn_app;
insert into learn.notes (person_id, title, body)
values (gen_random_uuid(), 'Not mine', 'Trying to write for another person');
rollback;
-- → ERROR: new row violates row-level security policy for table "notes"
```

If you run that block in pieces, run `rollback;` afterwards to end the failed transaction.

**The owner is not restricted:** you, as `neondb_owner`, still see every row:
```sql
select count(*) as owner_sees from learn.notes;
-- → owner_sees
-- → 2
```

That's why the Neon **Tables** page shows all users' data, while the app (switched to `docqa_rls`) only sees the logged-in user's.

## Lesson 16. Locks and a job queue

`for update` locks rows until the transaction ends; `skip locked` skips rows someone else has locked. Together they make a safe job queue, as in the app's `ingest_jobs`:

```sql
create table learn.jobs (
  id         int primary key,
  locked_at  timestamptz,
  attempts   int not null default 0
);
insert into learn.jobs (id) values (1), (2), (3);

update learn.jobs set locked_at = now(), attempts = attempts + 1
where id = (
  select id from learn.jobs
  where locked_at is null
  order by id
  limit 1
  for update skip locked
)
returning id, attempts;
-- → id | attempts
-- → 1  | 1
```

Run the `update` again and you get job 2, then 3. With two workers running at the same moment, `skip locked` makes each take a different job instead of waiting or both taking the same one.

## Lesson 17. Look at what you built

Postgres describes itself in system tables you can query:

```sql
select table_name from information_schema.tables
where table_schema = 'learn' order by table_name;
-- → items
-- → jobs
-- → notes
-- → people
```

```sql
select indexname, indexdef from pg_indexes
where schemaname = 'learn' order by indexname;
-- → items_pkey       | CREATE UNIQUE INDEX items_pkey ON learn.items USING btree (label)
-- → jobs_pkey        | CREATE UNIQUE INDEX jobs_pkey ON learn.jobs USING btree (id)
-- → notes_pkey       | CREATE UNIQUE INDEX notes_pkey ON learn.notes USING btree (id)
-- → notes_tsv_idx    | CREATE INDEX notes_tsv_idx ON learn.notes USING gin (tsv)
-- → people_email_key | CREATE UNIQUE INDEX people_email_key ON learn.people USING btree (lower(email))
-- → people_pkey      | CREATE UNIQUE INDEX people_pkey ON learn.people USING btree (id)
```

## Lesson 18. Clean up

```sql
drop schema learn cascade;   -- deletes the schema and everything in it
drop role learn_app;         -- deletes the practice role
```

`cascade` here means "also drop everything inside". The app's tables in `public` are untouched.

---

# Part B: Explore your real app data (read-only)

Every query here only **reads**. Transactions that switch roles end with `rollback`.

## B1. Documents and their versions
```sql
select d.title,
       v.version_no,
       v.status,
       v.is_current,
       v.page_count,
       pg_size_pretty(v.size_bytes::bigint) as file_size,
       v.created_at
from documents d
join document_versions v on v.document_id = d.id
order by d.title, v.version_no;
```

## B2. How a document was split into passages
```sql
select d.title, c.ord, c.page_start, c.page_end, c.heading, left(c.content, 80) as starts_with
from chunks c
join documents d on d.id = c.document_id
order by d.title, c.ord;
```

## B3. Look inside an embedding
```sql
select left(content, 40)          as passage,
       vector_dims(embedding)     as numbers,
       (embedding::real[])[1:5]   as first_five
from chunks
limit 3;
```
`vector_dims` should be 384. `::real[]` converts the vector to an ordinary array so you can slice the first five numbers.

## B4. Keyword search, the way the app does it
```sql
select left(content, 70) as passage,
       ts_rank_cd(tsv, q) as rank
from chunks, to_tsquery('english', 'skill | experience | project') as q
where tsv @@ q
order by rank desc
limit 5;
```
Change the words to ones in your own documents.

## B5. Meaning search: passages most like a given passage
There's no embedding model inside Postgres, so use an existing passage's embedding as the "question":
```sql
with target as (select embedding from chunks order by document_id, ord limit 1)
select left(c.content, 70) as passage,
       round((c.embedding <=> t.embedding)::numeric, 3) as distance
from chunks c, target t
order by c.embedding <=> t.embedding
limit 5;
```
The first row has distance 0: it's the passage itself.

## B6. Warnings and the AI overview (JSONB)
```sql
select d.title,
       jsonb_array_length(v.flags)          as warnings,
       v.flags -> 0 ->> 'kind'              as first_warning,
       v.overview ->> 'document_type'       as document_type,
       v.overview ->> 'summary'             as summary
from document_versions v
join documents d on d.id = v.document_id;
```

## B7. Saved answers (JSONB)
```sql
select q.content                                       as question,
       a.answer ->> 'status'                           as status,
       jsonb_array_length(a.answer -> 'statements')    as sentences,
       a.answer ->> 'withheld'                         as withheld,
       a.answer -> 'statements' -> 0 ->> 'text'        as first_sentence,
       a.answer -> 'citations'  -> 0 ->> 'quote'       as first_quote,
       a.redacted_at
from messages a
join messages q on q.conversation_id = a.conversation_id and q.role = 'user'
                and q.created_at = (select max(created_at) from messages x
                                    where x.conversation_id = a.conversation_id
                                      and x.role = 'user' and x.created_at < a.created_at)
where a.role = 'assistant'
order by a.created_at;
```
The `join` pairs each answer with the question just before it in the same chat.

## B8. Every index, constraint and policy
```sql
select tablename, indexname, indexdef
from pg_indexes where schemaname = 'public'
order by tablename, indexname;
```
```sql
select conrelid::regclass as table_name,
       conname            as constraint_name,
       pg_get_constraintdef(oid) as definition
from pg_constraint
where connamespace = 'public'::regnamespace
  and contype in ('p', 'f', 'u', 'c')     -- p = primary key, f = foreign key, u = unique, c = check
order by 1, 2;
```
`definition` shows things like `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE` and `CHECK (status = ANY (ARRAY['queued'::text, …]))`.
```sql
select tablename, policyname, cmd, qual as visible_rows_rule
from pg_policies
order by tablename;
```
`cmd` = `ALL` and `qual` = `(user_id = app_current_user())` for all six content tables.

## B9. Row-level security on the real tables
Run each block as a whole:
```sql
begin;
set local role docqa_rls;
select current_user, count(*) as documents_visible from documents;
rollback;
-- → docqa_rls | 0          (no user set: nothing is visible)
```
```sql
begin;
select set_config('app.user_id', (select id::text from users order by created_at limit 1), true);
set local role docqa_rls;
select current_user, app_current_user() as acting_for, count(*) as documents_visible from documents;
rollback;
-- → (first result: the id that was set)
-- → docqa_rls | <your user id> | <your number of documents>
```
This is exactly what `withUser()` does on every request.

## B10. How much space each table uses
```sql
select relname as table_name,
       pg_size_pretty(pg_total_relation_size(oid)) as total_size
from pg_class
where relnamespace = 'public'::regnamespace and relkind = 'r'
order by pg_total_relation_size(oid) desc;
```
`document_versions` is usually biggest because it stores the original files (`file_data`). `pg_total_relation_size` includes indexes.

---

# Part C: The same ideas in the app's TypeScript

The app uses the **`pg`** library (node-postgres) to send SQL.

**A query with parameters** (`apps/api/src/routes/auth.ts`). `$1` is filled in safely, never pasted into the SQL text, which prevents SQL injection:
```ts
const { rows } = await getPool().query<{ id: string; password_hash: string }>(
  `select id, password_hash from users where lower(email) = $1`,   // uses the lower(email) index (Lesson 11)
  [email],
);
```

**INSERT … RETURNING** and **ON CONFLICT** (sign-up). `on conflict do nothing` turns the unique-email error from Lesson 6 into "no row returned":
```ts
const { rows } = await getPool().query<{ id: string }>(
  `insert into users (email, password_hash) values ($1, $2) on conflict do nothing returning id`,
  [email, hash],
);
if (!rows[0]) throw new HttpError(409, "An account with this email already exists. Sign in instead.");
```

**A transaction** (`apps/api/src/db/index.ts`), Lesson 10 in code:
```ts
export async function withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const c = await getPool().connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback");   // any error undoes everything
    throw e;
  } finally {
    c.release();                  // give the connection back to the pool
  }
}
```

**Row-level security per request**, Lesson 15 / B9 in code:
```ts
export async function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withTx(async (tx) => {
    await tx.query("set local role docqa_rls");
    await tx.query("select set_config('app.user_id', $1, true)", [userId]);
    return fn(tx);
  });
}

// used like this — no "where user_id" needed for safety, RLS already limits it:
const docs = await withUser(userId, (tx) => tx.query(`select id, title from documents`));
```

**Locking** (`apps/api/src/routes/documents.ts`), Lesson 16:
```ts
await tx.query(`select id from documents where id = $1 for update`, [documentId]);
```

**JSONB in and out.** Objects are sent as JSON text and come back as JavaScript objects:
```ts
await tx.query(`update document_versions set flags = $2 where id = $1`, [versionId, JSON.stringify(flags)]);
const answer = rows[0].answer as Answer;   // pg turns jsonb into an object automatically
```

**Vectors** (`apps/api/src/rag/embed.ts` and `retrieve.ts`), Lesson 13:
```ts
export function toPgVector(v: number[]): string {
  return `[${v.map((x) => x.toFixed(6)).join(",")}]`;   // "[0.012345,-0.098765,…]"
}
// … order by embedding <=> $2::vector
```

**Cascade on account deletion** (`apps/api/src/routes/auth.ts`), Lesson 7:
```ts
// ON DELETE CASCADE removes documents, versions, file bytes, chunks, embeddings,
// conversations, messages and sessions in this one statement.
await getPool().query(`delete from users where id = $1`, [userId]);
```

**Migrations** (`apps/api/src/db/index.ts`). Each script runs once, inside a transaction, and is recorded:
```ts
for (const m of migrations) {
  if (done.has(m.id)) continue;            // already applied
  await c.query("begin");
  await c.query(m.sql);                    // e.g. 001_init: create table users …
  await c.query(`insert into schema_migrations (id) values ($1)`, [m.id]);
  await c.query("commit");
}
```

For the full schema and every backend flow, see [BACKEND-GUIDE.md](BACKEND-GUIDE.md).
