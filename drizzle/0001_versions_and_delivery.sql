CREATE TABLE IF NOT EXISTS versions (
  record_id TEXT PRIMARY KEY REFERENCES catalog(id), root_id TEXT NOT NULL, parent_id TEXT, generation INTEGER NOT NULL
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS versions_lineage ON versions(root_id,generation,record_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS declarations (
  name TEXT NOT NULL, record_id TEXT NOT NULL REFERENCES catalog(id), PRIMARY KEY(name,record_id)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS inbox_size (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), pending INTEGER NOT NULL CHECK(pending>=0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS deliveries (
  submission_id TEXT NOT NULL, lease_hash TEXT NOT NULL, request_hash TEXT NOT NULL, answer TEXT NOT NULL,
  PRIMARY KEY(submission_id,lease_hash)
) WITHOUT ROWID;
