-- A traffic row identifies one UTC Monday and one fixed operation class only.
CREATE TABLE discovery_weekly_samples (
  week INTEGER NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN (
    'http_search','http_proof','http_context','http_other_public',
    'mcp_search','mcp_proof','mcp_context','mcp_other_public',
    'web_search','web_search_referral','web_assistant_referral'
  )),
  samples INTEGER NOT NULL CHECK (samples > 0),
  PRIMARY KEY (week,operation)
) WITHOUT ROWID;
--> statement-breakpoint
-- These views read accepted, public catalog data. Imports and editorial prerequisites
-- cannot produce a kernel-use count. Legacy receipts without a parent audit are
-- excluded from the audited denominator. Published aliases cannot inflate it.
CREATE VIEW discovery_accepted_sources AS
SELECT id, json_extract(summary,'$.author') AS author,
  coalesce(json_extract(details,'$.verification.dependencyAudit.method')='lean-export-parent-closure-v1'
    AND json_extract(details,'$.verification.dependencyAudit.version')=1,0) AS parent_audited
FROM catalog
WHERE canonical_id=id AND kind IN ('theorem','paper')
  AND json_extract(details,'$.verification.tool')='lake comparator'
  AND json_extract(details,'$.verification.status')='accepted'
  AND json_extract(details,'$.verification.comparatorExit')=0;
--> statement-breakpoint
CREATE VIEW discovery_published_edges AS
SELECT e.source, e.target, e.type,
  (p.author IS NOT NULL AND p.author<>''
    AND coalesce(json_extract(t.summary,'$.author'),'')<>''
    AND p.author<>json_extract(t.summary,'$.author')) AS different_labels
FROM edges e
JOIN discovery_accepted_sources p ON p.id=e.source
JOIN catalog t ON t.id=e.target
WHERE e.type='cites' OR (e.type='kernel_uses' AND p.parent_audited=1
  AND t.kind IN ('theorem','paper') AND json_extract(t.details,'$.verification.status')='accepted'
  AND json_extract(t.details,'$.verification.comparatorExit')=0
  AND json_extract(t.details,'$.verification.tool')='lake comparator');
--> statement-breakpoint
-- Only exact, already-public submission display labels enter this set. It has no
-- relationship to a visitor, client or request. This avoids indexing all historical rows.
CREATE TABLE discovery_public_authors (label TEXT PRIMARY KEY) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE discovery_graph_counts (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  started_week INTEGER NOT NULL DEFAULT (CAST((unixepoch()-345600)/604800 AS INTEGER)),
  through_seq INTEGER NOT NULL DEFAULT 0,
  accepted_proofs INTEGER NOT NULL DEFAULT 0,
  parent_audited_proofs INTEGER NOT NULL DEFAULT 0,
  kernel_use_edges INTEGER NOT NULL DEFAULT 0,
  reusing_proofs INTEGER NOT NULL DEFAULT 0,
  cross_label_edges INTEGER NOT NULL DEFAULT 0,
  cross_label_proofs INTEGER NOT NULL DEFAULT 0,
  citation_edges INTEGER NOT NULL DEFAULT 0,
  contributor_labels INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TRIGGER discovery_count_author AFTER INSERT ON discovery_public_authors
BEGIN
  UPDATE discovery_graph_counts SET contributor_labels=contributor_labels+1 WHERE singleton=1;
END;
--> statement-breakpoint
CREATE TRIGGER discovery_open_week AFTER INSERT ON discovery_weekly_samples
BEGIN
  DELETE FROM discovery_weekly_samples
  WHERE week < (SELECT max(week) FROM discovery_weekly_samples) - 12;
END;
