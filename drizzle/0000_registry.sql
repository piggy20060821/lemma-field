CREATE TABLE IF NOT EXISTS objects (
  digest TEXT PRIMARY KEY, content TEXT NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS catalog (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('theorem','paper','conjecture')),
  field TEXT NOT NULL, title TEXT NOT NULL,
  canonical_id TEXT NOT NULL,
  is_alias INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL, details TEXT NOT NULL,
  published TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS catalog_newest ON catalog(is_alias,seq DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS catalog_kind ON catalog(kind,is_alias,seq DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS catalog_field ON catalog(field,is_alias,seq DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS catalog_canonical ON catalog(canonical_id,seq);
--> statement-breakpoint
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(terms,content='',tokenize='unicode61 remove_diacritics 2',prefix='2 3');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS edges (
  source TEXT NOT NULL REFERENCES catalog(id),
  target TEXT NOT NULL REFERENCES catalog(id),
  type TEXT NOT NULL,
  PRIMARY KEY(source,type,target), CHECK(source<>target)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS edges_inbound ON edges(target,type,source);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS forms (
  version TEXT NOT NULL, hash TEXT NOT NULL, canonical TEXT NOT NULL,
  record_id TEXT NOT NULL REFERENCES catalog(id), declaration TEXT NOT NULL,
  witness TEXT NOT NULL,
  PRIMARY KEY(record_id,declaration)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS forms_bucket ON forms(version,hash,record_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('queued','approved','verifying','published','rejected')),
  created TEXT NOT NULL, body TEXT NOT NULL, receipt_hash TEXT NOT NULL,
  proof_hash TEXT, challenge_hash TEXT, review TEXT, verdict TEXT,
  lease TEXT, available_at INTEGER NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0, updated TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS submission_jobs ON submissions(status,available_at,created);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS retry_keys (
  key_hash TEXT PRIMARY KEY, body_hash TEXT NOT NULL, receipt_hash TEXT NOT NULL, submission_id TEXT NOT NULL REFERENCES submissions(id)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL, record_id TEXT NOT NULL REFERENCES catalog(id), at TEXT NOT NULL,
  body TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS frontier (
  record_id TEXT PRIMARY KEY REFERENCES catalog(id), priority INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('open','resolved')), available_at INTEGER NOT NULL DEFAULT 0,
  lease_hash TEXT, agent TEXT, last_activity INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS frontier_eligibility ON frontier(state,available_at,priority DESC,record_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS frontier_rank ON frontier(state,priority DESC,last_activity,record_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS checkpoints (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, record_id TEXT NOT NULL REFERENCES frontier(record_id),
  agent TEXT NOT NULL, note TEXT NOT NULL, next_step TEXT NOT NULL, created TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS checkpoints_record ON checkpoints(record_id,seq DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS counts (kind TEXT PRIMARY KEY, n INTEGER NOT NULL) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS limits (bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS limits_expiry ON limits(expires);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;

--> statement-breakpoint
CREATE TABLE IF NOT EXISTS txn_assert (ok INTEGER NOT NULL CHECK(ok=1));
