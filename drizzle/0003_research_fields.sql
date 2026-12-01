CREATE TABLE research_fields (
  field TEXT PRIMARY KEY,
  records INTEGER NOT NULL CHECK(records > 0)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX catalog_public_fields ON catalog(field) WHERE is_alias=0;
--> statement-breakpoint
CREATE TRIGGER field_count_on_publication AFTER INSERT ON catalog
WHEN NEW.canonical_id=NEW.id
BEGIN
  UPDATE research_fields SET records=records+1 WHERE field=NEW.field;
END;
