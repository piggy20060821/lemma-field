ALTER TABLE submissions ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE submissions ADD COLUMN cycle INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE submissions ADD COLUMN verification_hold INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE submissions SET attempts=min(3,retry_count+(status='verifying')),
 verification_hold=(status='approved' AND retry_count>=3) WHERE status IN ('approved','verifying');
--> statement-breakpoint
CREATE INDEX verification_ready ON submissions(verification_hold,status,available_at,created);
--> statement-breakpoint
CREATE TABLE verification_attempts (
 submission_id TEXT NOT NULL REFERENCES submissions(id), cycle INTEGER NOT NULL, attempt INTEGER NOT NULL,
 started TEXT NOT NULL, finished TEXT, outcome TEXT, reason TEXT, log_digest TEXT,
 PRIMARY KEY(submission_id,cycle,attempt)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE reviewer_actions (
 seq INTEGER PRIMARY KEY, submission_id TEXT NOT NULL REFERENCES submissions(id), reviewer TEXT NOT NULL,
 decision TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX reviewer_history ON reviewer_actions(submission_id,seq DESC);
--> statement-breakpoint
CREATE TABLE checkpoint_structure (
 seq INTEGER PRIMARY KEY REFERENCES checkpoints(seq), activity TEXT NOT NULL, records TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE versioned_forms (
 version TEXT NOT NULL, hash TEXT NOT NULL, canonical TEXT NOT NULL,
 record_id TEXT NOT NULL REFERENCES catalog(id), declaration TEXT NOT NULL, witness TEXT NOT NULL,
 PRIMARY KEY(record_id,declaration,version)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX versioned_forms_bucket ON versioned_forms(version,hash,record_id);
--> statement-breakpoint
CREATE VIEW certified_forms AS SELECT * FROM forms UNION ALL SELECT * FROM versioned_forms;
--> statement-breakpoint
CREATE TABLE quota_guard (within_quota INTEGER NOT NULL CHECK(within_quota=1));
--> statement-breakpoint
CREATE TRIGGER verifier_lease_open AFTER UPDATE OF lease ON submissions
 WHEN NEW.status='verifying' AND NEW.lease IS NOT NULL AND OLD.lease IS NULL
 BEGIN
   INSERT INTO verification_attempts(submission_id,cycle,attempt,started)
     VALUES(NEW.id,NEW.cycle,NEW.attempts,NEW.updated);
 END;
--> statement-breakpoint
CREATE TRIGGER verifier_lease_close AFTER UPDATE OF lease ON submissions
 WHEN OLD.lease IS NOT NULL AND NEW.lease IS NULL
 BEGIN
   UPDATE verification_attempts SET finished=NEW.updated,
     outcome=coalesce(json_extract(NEW.verdict,'$.outcome'),json_extract(NEW.verdict,'$.status')),
     reason=json_extract(NEW.verdict,'$.reason'),log_digest=json_extract(NEW.verdict,'$.logDigest')
     WHERE submission_id=NEW.id AND cycle=OLD.cycle AND attempt=OLD.attempts;
 END;
