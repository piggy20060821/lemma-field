CREATE TABLE research_fields (
  field TEXT PRIMARY KEY,
  records INTEGER NOT NULL CHECK(records > 0)
) WITHOUT ROWID;
--> statement-breakpoint
INSERT INTO research_fields(field,records)
SELECT field,COUNT(*) FROM catalog WHERE is_alias=0 GROUP BY field;
