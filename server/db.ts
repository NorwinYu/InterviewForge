import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { config, nowIso, profileDir } from './config'

export const APP_SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  role TEXT,
  type TEXT,
  config TEXT NOT NULL,
  state TEXT NOT NULL,
  status TEXT NOT NULL,
  phase TEXT,
  started_at TEXT,
  ended_at TEXT,
  score REAL,
  report TEXT,
  cost REAL DEFAULT 0,
  tokens INTEGER DEFAULT 0,
  archived INTEGER DEFAULT 0,
  active_report_version INTEGER,
  retry_of TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  run_id TEXT,
  audience TEXT NOT NULL,
  type TEXT NOT NULL,
  at TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id, seq);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  parent_run_id TEXT,
  agent TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT,
  input TEXT,
  output TEXT,
  error TEXT,
  steps INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tool_approvals (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  run_id TEXT,
  server_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS report_versions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  score REAL,
  verdict TEXT,
  report TEXT,
  hash TEXT,
  signature TEXT,
  model TEXT,
  meta TEXT,
  note TEXT,
  created_at TEXT,
  UNIQUE(session_id, version)
);
CREATE TABLE IF NOT EXISTS checkpoints (
  run_id TEXT PRIMARY KEY,
  seq INTEGER,
  state TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS interrupts (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  session_id TEXT,
  kind TEXT NOT NULL,
  payload TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  resolution TEXT
);
CREATE TABLE IF NOT EXISTS tool_calls (
  call_id TEXT PRIMARY KEY,
  run_id TEXT,
  name TEXT NOT NULL,
  args TEXT,
  result TEXT,
  ok INTEGER,
  duration_ms INTEGER,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS kb_collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  shared INTEGER DEFAULT 0,
  owner TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS kb_documents (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  hash TEXT,
  imported_at TEXT
);
CREATE TABLE IF NOT EXISTS kb_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  collection_id TEXT NOT NULL,
  ordinal INTEGER,
  heading TEXT,
  text TEXT NOT NULL,
  tokens INTEGER,
  embedding BLOB
);
CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(chunk_id UNINDEXED, heading, text, tokenize = 'unicode61');
-- Change counter for the in-process search cache: triggers fire on ANY write to
-- kb_chunks (including raw SQL), so a cached vector matrix can never go stale.
CREATE TABLE IF NOT EXISTS kb_meta (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO kb_meta(id, version) VALUES (1, 0);
CREATE TRIGGER IF NOT EXISTS kb_chunks_version_ins AFTER INSERT ON kb_chunks BEGIN UPDATE kb_meta SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER IF NOT EXISTS kb_chunks_version_upd AFTER UPDATE ON kb_chunks BEGIN UPDATE kb_meta SET version = version + 1 WHERE id = 1; END;
CREATE TRIGGER IF NOT EXISTS kb_chunks_version_del AFTER DELETE ON kb_chunks BEGIN UPDATE kb_meta SET version = version + 1 WHERE id = 1; END;
CREATE TABLE IF NOT EXISTS resumes (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  track TEXT DEFAULT 'backend',
  source_name TEXT,
  structured TEXT NOT NULL,
  confirmed INTEGER DEFAULT 0,
  active INTEGER DEFAULT 0,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS memory_blocks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tokens INTEGER DEFAULT 0,
  pinned INTEGER DEFAULT 1,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  summary TEXT NOT NULL,
  importance REAL DEFAULT 0.5,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS facts (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  entity TEXT,
  valid_from TEXT,
  valid_to TEXT,
  confidence REAL,
  source TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS reflections (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  session_id TEXT,
  tags TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS learner_kp (
  kp_id TEXT PRIMARY KEY,
  theme TEXT,
  name TEXT,
  importance REAL DEFAULT 0.5,
  mastery REAL DEFAULT 0.5,
  confidence REAL DEFAULT 0.5,
  attempts INTEGER DEFAULT 0,
  last_at TEXT,
  outside INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS kp_snapshots (
  session_id TEXT NOT NULL,
  kp_id TEXT NOT NULL,
  mastery REAL,
  exams INTEGER,
  created_at TEXT,
  PRIMARY KEY (session_id, kp_id)
);
CREATE TABLE IF NOT EXISTS recordings (
  id TEXT PRIMARY KEY,
  question_id TEXT,
  session_id TEXT,
  path TEXT NOT NULL,
  mime TEXT,
  bytes INTEGER,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS web_snapshots (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT,
  text TEXT NOT NULL,
  hash TEXT,
  fetched_at TEXT,
  session_id TEXT
);
CREATE TABLE IF NOT EXISTS review_log (
  id TEXT PRIMARY KEY,
  review_id TEXT,
  kp_id TEXT,
  rating TEXT,
  stability REAL,
  difficulty REAL,
  due_at TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS review_queue (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  kp_id TEXT NOT NULL,
  due_at TEXT,
  reason TEXT,
  stability REAL DEFAULT 1,
  difficulty REAL DEFAULT 5,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS usage (
  id TEXT PRIMARY KEY,
  cache_hit INTEGER DEFAULT 0,
  cache_miss INTEGER DEFAULT 0,
  session_id TEXT,
  run_id TEXT,
  agent TEXT,
  engine TEXT,
  model TEXT,
  input_tokens INTEGER DEFAULT 0,
  output_tokens INTEGER DEFAULT 0,
  cost REAL DEFAULT 0,
  at TEXT
);
CREATE TABLE IF NOT EXISTS egress (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  destination TEXT,
  data_class TEXT,
  bytes INTEGER DEFAULT 0,
  at TEXT
);
CREATE TABLE IF NOT EXISTS lineage_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  op TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL,
  projected_at TEXT
);
CREATE TABLE IF NOT EXISTS kb_eval_sets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  collection_id TEXT,
  golden TEXT NOT NULL,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS kb_eval_runs (
  id TEXT PRIMARY KEY,
  set_id TEXT,
  top_k INTEGER,
  recall REAL,
  mrr REAL,
  hit_rate REAL,
  detail TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS retention_overrides (
  category TEXT PRIMARY KEY,
  days INTEGER
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
`

const SYSTEM_SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  title TEXT,
  pin_salt TEXT,
  pin_hash TEXT,
  avatar TEXT,
  created_at TEXT,
  last_used TEXT,
  token_version INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS profile_tokens (
  jti TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  user_agent TEXT,
  ip TEXT,
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_profile_tokens_profile ON profile_tokens(profile_id, issued_at);
CREATE TABLE IF NOT EXISTS job_runs (
  id TEXT PRIMARY KEY,
  job TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS models (
  extra_files TEXT,
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  capability TEXT NOT NULL,
  source_url TEXT NOT NULL,
  file_name TEXT,
  size_bytes INTEGER DEFAULT 0,
  downloaded_bytes INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'not_installed',
  error TEXT,
  sha256 TEXT,
  installed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  transport TEXT DEFAULT 'http',
  command TEXT,
  token_ref TEXT,
  enabled INTEGER DEFAULT 1,
  approval_mode TEXT NOT NULL DEFAULT 'auto',
  tools TEXT,
  disabled_tools TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS provider_key_history (
  id TEXT PRIMARY KEY,
  provider_id TEXT,
  key_masked TEXT,
  key_ref TEXT,
  actor TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL,
  base_url TEXT,
  key_ref TEXT,
  capabilities TEXT,
  default_model TEXT,
  scope TEXT,
  enabled INTEGER DEFAULT 1,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS capability_routes (
  key TEXT PRIMARY KEY,
  provider_id TEXT,
  engine TEXT,
  model TEXT,
  locality TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS admin_settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
`

const LINEAGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  label TEXT,
  meta TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  type TEXT NOT NULL,
  meta TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_edges_from ON edges(from_id);
CREATE INDEX IF NOT EXISTS idx_edges_to ON edges(to_id);
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  session_id TEXT,
  agent TEXT,
  engine TEXT,
  model TEXT,
  protocol TEXT,
  prompt_version TEXT,
  started_at TEXT,
  duration_ms INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost REAL,
  context TEXT,
  saw TEXT,
  request_ref TEXT,
  response_ref TEXT,
  thinking TEXT,
  error TEXT
);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  artifact_id TEXT,
  question_id TEXT,
  text TEXT NOT NULL,
  status TEXT NOT NULL,
  source_ids TEXT,
  verification TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS payloads (
  hash TEXT PRIMARY KEY,
  mime TEXT,
  data BLOB,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_payloads_created ON payloads(created_at);
`

export type DB = Database.Database
export type Row = Record<string, any>

export function openDb(file: string, schema: string): DB {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = NORMAL')
  db.pragma('foreign_keys = ON')
  db.exec(schema)
  if (!db.pragma('user_version', { simple: true })) db.pragma('user_version = 1')
  return db
}

export function openSystemDb() {
  const db = openDb(path.join(config.dataDir, 'system.db'), SYSTEM_SCHEMA)
  for (const sql of [
    'ALTER TABLE profiles ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE mcp_servers ADD COLUMN tools TEXT',
    'ALTER TABLE mcp_servers ADD COLUMN disabled_tools TEXT',
    "ALTER TABLE mcp_servers ADD COLUMN transport TEXT DEFAULT 'http'",
    'ALTER TABLE mcp_servers ADD COLUMN command TEXT',
    'ALTER TABLE providers ADD COLUMN default_model TEXT',
    'ALTER TABLE models ADD COLUMN extra_files TEXT',
    'ALTER TABLE models ADD COLUMN etag TEXT',
  ]) {
    try {
      db.exec(sql)
    } catch {
      /* already migrated */
    }
  }
  try {
    db.exec('ALTER TABLE profiles ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0')
  } catch {
    /* already migrated */
  }
  try {
    db.exec("ALTER TABLE mcp_servers ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'auto'")
  } catch {
    /* already migrated */
  }
  return db
}

/** Does this database already have the column? SQLite has no `ADD COLUMN IF NOT EXISTS`. */
function hasColumn(db: DB, table: string, column: string): boolean {
  try {
    return (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).some((c) => c.name === column)
  } catch {
    return false
  }
}

/** Add a column only when it is missing, so a migration can be re-run safely. */
export function addColumnIfMissing(db: DB, table: string, column: string, ddl: string) {
  if (!hasColumn(db, table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
}

/**
 * Numbered migrations. `user_version` records how far a database has been taken, so a new build
 * knows exactly what to apply instead of swallowing every ALTER error and hoping.
 *
 * Migration 1 is the baseline that older databases already report: everything before it is the
 * original schema. Migration 2 is the set of columns added after that, written as idempotent
 * checks so a database sitting at version 1 (which may or may not have them) converges.
 */
export const APP_MIGRATIONS: { version: number; note: string; up: (db: DB) => void }[] = [
  { version: 1, note: 'baseline schema', up: () => {} },
  {
    version: 2,
    note: 'columns added after the first release',
    up: (db) => {
      addColumnIfMissing(db, 'resumes', 'track', "track TEXT DEFAULT 'backend'")
      addColumnIfMissing(db, 'resumes', 'source_name', 'source_name TEXT')
      addColumnIfMissing(db, 'resumes', 'active', 'active INTEGER DEFAULT 0')
      addColumnIfMissing(db, 'recordings', 'question_id', 'question_id TEXT')
      addColumnIfMissing(db, 'sessions', 'archived', 'archived INTEGER DEFAULT 0')
      addColumnIfMissing(db, 'sessions', 'active_report_version', 'active_report_version INTEGER')
      addColumnIfMissing(db, 'sessions', 'retry_of', 'retry_of TEXT')
      addColumnIfMissing(db, 'review_queue', 'session_id', 'session_id TEXT')
      addColumnIfMissing(db, 'report_versions', 'hash', 'hash TEXT')
      addColumnIfMissing(db, 'report_versions', 'signature', 'signature TEXT')
      addColumnIfMissing(db, 'report_versions', 'meta', 'meta TEXT')
      addColumnIfMissing(db, 'usage', 'cache_hit', 'cache_hit INTEGER DEFAULT 0')
      addColumnIfMissing(db, 'usage', 'cache_miss', 'cache_miss INTEGER DEFAULT 0')
    },
  },
  {
    version: 3,
    note: 'backfill the active résumé',
    up: (db) => {
      db.exec(
        'UPDATE resumes SET active = 1 WHERE id = (SELECT id FROM resumes ORDER BY created_at DESC LIMIT 1) AND NOT EXISTS (SELECT 1 FROM resumes WHERE active = 1)',
      )
    },
  },
  {
    version: 4,
    note: 'optimistic concurrency for session state',
    up: (db) => {
      // Every state write bumps this; a writer that read an older version is refused instead of
      // silently overwriting whatever happened in between.
      addColumnIfMissing(db, 'sessions', 'version', 'version INTEGER NOT NULL DEFAULT 0')
    },
  },
  {
    version: 5,
    note: 'knowledge points become stored, mergeable entities',
    up: (db) => {
      // Topics used to be recomputed from chunk headings on every request: nothing to review,
      // rename, merge or pin, and the same heading could be counted twice or lost silently.
      // They are now first-class rows with their sources and a merge audit trail.
      db.exec(`
CREATE TABLE IF NOT EXISTS kb_topics (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL,
  theme TEXT NOT NULL,
  name TEXT NOT NULL,
  canonical_name TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  importance REAL NOT NULL DEFAULT 0.6,
  chunks INTEGER NOT NULL DEFAULT 0,
  merged_from TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kb_topic_sources (
  topic_id TEXT NOT NULL,
  heading TEXT NOT NULL,
  path TEXT,
  document_id TEXT,
  chunks INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (topic_id, heading)
);
CREATE TABLE IF NOT EXISTS kb_topic_merges (
  id TEXT PRIMARY KEY,
  into_topic TEXT NOT NULL,
  from_name TEXT NOT NULL,
  score REAL NOT NULL DEFAULT 0,
  reason TEXT,
  decision TEXT NOT NULL DEFAULT 'pending',
  decided_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_topics_theme ON kb_topics(theme, status);
CREATE INDEX IF NOT EXISTS idx_kb_topics_collection ON kb_topics(collection_id, status);
CREATE INDEX IF NOT EXISTS idx_kb_topic_sources_topic ON kb_topic_sources(topic_id);
CREATE INDEX IF NOT EXISTS idx_kb_topic_merges_decision ON kb_topic_merges(decision, into_topic);
`)
    },
  },
  {
    version: 6,
    note: 'knowledge points carry a kind so the picker can lead with drillable topics',
    up: (db) => {
      addColumnIfMissing(db, 'kb_topics', 'kind', "kind TEXT NOT NULL DEFAULT 'technical'")
      db.exec('CREATE INDEX IF NOT EXISTS idx_kb_topics_kind ON kb_topics(kind, status)')
    },
  },
  {
    version: 7,
    note: 'model-proposed topic curation, reviewable before it is applied',
    up: (db) => {
      // The model can propose merges, renames and drops; nothing here changes a topic until the
      // user accepts. Storing the proposal (not the effect) makes the review step honest and the
      // acceptance auditable.
      db.exec(`
CREATE TABLE IF NOT EXISTS kb_topic_proposals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  model TEXT,
  provider TEXT,
  topics_sent INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_kb_topic_proposals_status ON kb_topic_proposals(status, created_at);
`)
    },
  },
  {
    version: 8,
    note: 'kb_fts splits heading and text so bm25 can weight a title hit above a body hit',
    up: (db) => {
      const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='kb_fts'").get() as { sql?: string } | undefined
      if (row?.sql && row.sql.includes('search_text')) {
        db.exec('DROP TABLE kb_fts')
        db.exec("CREATE VIRTUAL TABLE kb_fts USING fts5(chunk_id UNINDEXED, heading, text, tokenize = 'unicode61')")
        // Rows are rebuilt lazily by the first search after the upgrade (see ensureFtsShape
        // in capabilities/kb.ts): the tokenizer lives there, and duplicating it here would
        // let the two copies drift.
      }
    },
  },
  {
    version: 9,
    note: 'topics gain a parent so the picker can group by subject, not just folder theme',
    up: (db) => {
      // Parents are themselves topic rows (kind='group'), so renaming/ignoring/merging a
      // parent works with the operations that already exist.
      addColumnIfMissing(db, 'kb_topics', 'parent_id', 'parent_id TEXT')
      db.exec('CREATE INDEX IF NOT EXISTS idx_kb_topics_parent ON kb_topics(parent_id, status)')
    },
  },
  {
    version: 10,
    note: 'session cost/tokens columns are re-derived from state.counters after the drift bug',
    up: (db) => {
      // Before the field-scoped write, `updateSession` merged the patch over a stale row, so
      // a state write that carried new counters left `cost`/`tokens` at their old values.
      // Re-derive once: state.counters is the authoritative number.
      db.exec(`
UPDATE sessions
SET cost = COALESCE(json_extract(state, '$.counters.costUsd'), cost),
    tokens = COALESCE(json_extract(state, '$.counters.tokens'), tokens)
WHERE json_valid(state)
  AND json_extract(state, '$.counters.costUsd') IS NOT NULL
`)
    },
  },
  {
    version: 11,
    note: 'idempotency keys so a retried expensive POST is applied once',
    up: (db) => {
      // A timed-out answer that the client retries must not append a second answer or bill a
      // second judging run. The key is supplied by the caller; the stored response is replayed
      // verbatim, so the retry sees exactly what the original request produced.
      db.exec(`
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  route TEXT NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_idempotency_created ON idempotency_keys(created_at);
`)
    },
  },
  {
    version: 12,
    note: 'sessions can be locked so retention never removes them',
    up: (db) => {
      // The retention tab has been telling users "locked sessions are exempt" since it shipped,
      // with no column behind it. This makes the promise real.
      addColumnIfMissing(db, 'sessions', 'locked', 'locked INTEGER DEFAULT 0')
      db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_ended ON sessions(ended_at)')
    },
  },
  {
    version: 13,
    note: 'archived is never NULL so the archived index can serve the default session list',
    up: (db) => {
      // COALESCE(archived,0) = 0 in the list query defeated idx_sessions_archived; normalizing
      // the column once lets the plain equality predicate use it.
      db.exec('UPDATE sessions SET archived = 0 WHERE archived IS NULL')
    },
  },
  {
    version: 14,
    note: 'learner_kp rows named after a chunk id get the heading they cite',
    up: (db) => {
      // The generator sometimes quotes retrieval ids (K13579) as knowledgePointIds, and the
      // learner model stored them verbatim — the heatmap then showed ids instead of points.
      const bad = db.prepare("SELECT kp_id, theme FROM learner_kp WHERE kp_id GLOB 'K[0-9]*' AND name = kp_id").all() as any[]
      if (!bad.length) return
      const chunkOf = db.prepare('SELECT heading, document_id FROM kb_chunks WHERE id = ?')
      const docOf = db.prepare('SELECT title FROM kb_documents WHERE id = ?')
      const themeOf = db.prepare('SELECT t.theme AS theme FROM kb_topic_sources s JOIN kb_topics t ON t.id = s.topic_id WHERE s.heading = ? LIMIT 1')
      const rename = db.prepare('UPDATE learner_kp SET name = ?, theme = ? WHERE kp_id = ?')
      for (const row of bad) {
        const chunk = chunkOf.get(row.kp_id) as any
        if (!chunk) continue
        const title = String((docOf.get(chunk.document_id) as any)?.title ?? '').trim()
        // Chunk headings are a "title › section" path; topics and labels use the section alone.
        const path = String(chunk.heading ?? '').trim()
        let name = path.includes(' › ') ? path.slice(path.lastIndexOf(' › ') + 3).trim() : path && path !== title ? path : ''
        if (!name) {
          const base = title.split('/').pop() ?? title
          name = base.replace(/\.[A-Za-z0-9]+$/, '') || title
        }
        if (!name) continue
        rename.run(name, (themeOf.get(name) as any)?.theme ?? row.theme, row.kp_id)
      }
    },
  },
  {
    version: 15,
    note: 'memory rows get the columns the retrieval and conflict work needs',
    up: (db) => {
      // `facts` needs a subject to answer "are these two statements about the same thing", and an
      // importance separate from confidence (how much it matters vs how sure we are). Reflections
      // need their own weight instead of the hardcoded 0.9 that made every model-written insight
      // rank top — a wrong one then reinforced itself in every later session.
      addColumnIfMissing(db, 'facts', 'subject', 'subject TEXT')
      addColumnIfMissing(db, 'facts', 'importance', 'importance REAL DEFAULT 0.5')
      addColumnIfMissing(db, 'facts', 'superseded_by', 'superseded_by TEXT')
      addColumnIfMissing(db, 'reflections', 'importance', 'importance REAL DEFAULT 0.45')
      addColumnIfMissing(db, 'reflections', 'hits', 'hits INTEGER DEFAULT 0')
      addColumnIfMissing(db, 'reflections', 'last_used_at', 'last_used_at TEXT')
      db.exec('CREATE INDEX IF NOT EXISTS idx_facts_subject ON facts(subject, valid_to)')
      db.exec('CREATE INDEX IF NOT EXISTS idx_episodes_importance ON episodes(importance, created_at)')
    },
  },
  {
    version: 16,
    note: 'memory gets its own FTS5 index, tokenized with the same CJK segmenter as the KB',
    up: (db) => {
      // `memorySearch` matched substrings of the raw query, so a Chinese question without spaces
      // became one token and almost never matched. The text stored here is pre-segmented by the
      // same `tokens()` the knowledge base uses (chars + bigrams), which is what makes a
      // space-less Chinese query work; the rows are backfilled on first search.
      db.exec(`
CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  ref_id UNINDEXED,
  kind UNINDEXED,
  text
);
`)
    },
  },
  {
    version: 17,
    note: 'memory deletions leave a trace: why it was forgotten, and when',
    up: (db) => {
      // "It is not in my memory any more" had three possible causes — never recorded, deleted
      // with its session, or superseded — and nothing could tell them apart afterwards.
      db.exec(`
CREATE TABLE IF NOT EXISTS memory_evictions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  detail TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evictions_kind ON memory_evictions(kind, at);
`)
    },
  },
  {
    version: 18,
    note: 'A2A tasks: an external agent can discover this host and drive one interview',
    up: (db) => {
      // A2A is a task protocol: the caller sends a message, gets a task id back, and polls it.
      // The row is the task; the session it points at holds the actual interview.
      db.exec(`
CREATE TABLE IF NOT EXISTS a2a_tasks (
  id TEXT PRIMARY KEY,
  context_id TEXT NOT NULL,
  session_id TEXT,
  state TEXT NOT NULL,
  input TEXT,
  output TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_a2a_context ON a2a_tasks(context_id, created_at);
`)
    },
  },
]

export function schemaVersion(db: DB): number {
  return Number(db.pragma('user_version', { simple: true }) ?? 0)
}

/** Apply every migration newer than the recorded version, each in its own transaction. */
export function migrateAppDb(app: DB) {
  let current = schemaVersion(app)
  for (const migration of APP_MIGRATIONS) {
    if (migration.version <= current) continue
    app.transaction(() => {
      migration.up(app)
      app.pragma(`user_version = ${migration.version}`)
    })()
    current = migration.version
  }
}


/**
 * Secondary indexes. These reference columns that arrived with later migrations, so they cannot
 * live in APP_SCHEMA: opening a database from an older build would fail while creating an index
 * on a column that is about to be added.
 */
export function ensureAppIndexes(db: DB) {
  for (const sql of [
    'CREATE INDEX IF NOT EXISTS idx_runs_session ON runs(session_id, started_at)',
    'CREATE INDEX IF NOT EXISTS idx_interrupts_session ON interrupts(session_id, resolved_at)',
    'CREATE INDEX IF NOT EXISTS idx_usage_session ON usage(session_id, at)',
    'CREATE INDEX IF NOT EXISTS idx_tool_calls_run ON tool_calls(run_id, call_id)',
    'CREATE INDEX IF NOT EXISTS idx_sessions_archived ON sessions(archived, started_at)',
    'CREATE INDEX IF NOT EXISTS idx_review_queue_due ON review_queue(due_at)',
    'CREATE INDEX IF NOT EXISTS idx_review_queue_session ON review_queue(session_id)',
    'CREATE INDEX IF NOT EXISTS idx_review_queue_kp ON review_queue(kp_id)',
    'CREATE INDEX IF NOT EXISTS idx_review_log_review ON review_log(review_id)',
    'CREATE INDEX IF NOT EXISTS idx_events_audience_at ON events(audience, at)',
    'CREATE INDEX IF NOT EXISTS idx_checkpoints_created ON checkpoints(created_at)',
    'CREATE INDEX IF NOT EXISTS idx_kp_snapshots_created ON kp_snapshots(created_at)',
    'CREATE INDEX IF NOT EXISTS idx_web_snapshots_fetched ON web_snapshots(fetched_at)',
    'CREATE INDEX IF NOT EXISTS idx_recordings_created ON recordings(created_at)',
    'CREATE INDEX IF NOT EXISTS idx_recordings_session ON recordings(session_id)',
  ]) {
    try {
      db.exec(sql)
    } catch {
      /* an older schema may still lack the column; the next open retries */
    }
  }
}

export function openProfileDbs(profileId: string) {
  const dir = profileDir(profileId)
  fs.mkdirSync(dir, { recursive: true })
  const app = openDb(path.join(dir, 'app.db'), APP_SCHEMA)
  migrateAppDb(app)
  ensureAppIndexes(app)
  const lineage = openDb(path.join(dir, 'lineage.db'), LINEAGE_SCHEMA)
  try {
    lineage.exec('ALTER TABLE claims ADD COLUMN session_id TEXT')
  } catch {
    /* already migrated */
  }
  return { app, lineage }
}

export function closeDbs(...dbs: DB[]) {
  dbs.forEach((db) => {
    try {
      db.close()
    } catch {
      /* ignore */
    }
  })
}

export function json<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

export function touchSession(db: DB, sessionId: string) {
  db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(nowIso(), sessionId)
}

/* ---------------- shared knowledge base (cross-Profile) ---------------- */

export const SHARED_SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS shared_collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  owner TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shared_acl (
  collection_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('use','edit','admin')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (collection_id, profile_id)
);
CREATE TABLE IF NOT EXISTS shared_audit (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  collection_id TEXT,
  target TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_shared_audit_at ON shared_audit(at);
CREATE TABLE IF NOT EXISTS shared_documents (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  hash TEXT,
  imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS shared_doc_versions (
  id TEXT PRIMARY KEY,
  document_id TEXT,
  collection_id TEXT,
  path TEXT,
  title TEXT,
  content TEXT,
  archived_by TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS shared_chunks (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  heading TEXT,
  text TEXT NOT NULL,
  embedding BLOB
);
CREATE INDEX IF NOT EXISTS idx_shared_chunks_collection ON shared_chunks(collection_id);
CREATE INDEX IF NOT EXISTS idx_shared_docs_collection ON shared_documents(collection_id);
CREATE VIRTUAL TABLE IF NOT EXISTS shared_fts USING fts5(chunk_id UNINDEXED, heading, text, tokenize = 'unicode61');
`

export function openSharedDb() {
  return openDb(path.join(config.dataDir, 'shared.db'), SHARED_SCHEMA)
}
