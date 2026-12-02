-- Each trusted origin has its own catalog snapshot and publication cursor.
CREATE TABLE indexnow_delivery (
  origin TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'backfill' CHECK(phase IN ('backfill','events')),
  catalog_end INTEGER NOT NULL,
  catalog_cursor INTEGER NOT NULL DEFAULT 0,
  event_cursor INTEGER NOT NULL,
  event_end INTEGER NOT NULL DEFAULT 0,
  after_id TEXT NOT NULL DEFAULT '',
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  next_attempt INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  last_http INTEGER,
  last_error TEXT,
  last_success INTEGER,
  accepted_urls INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX indexnow_public_events ON events(seq) WHERE event='published';
