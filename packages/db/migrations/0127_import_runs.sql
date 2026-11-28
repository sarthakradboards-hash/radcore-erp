CREATE TABLE "radcore"."import_runs" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"step" text NOT NULL,
	"file_id" uuid NOT NULL,
	"commit" boolean NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"sha256" text,
	"rows" integer,
	"problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "ck_import_runs_step" CHECK ("radcore"."import_runs"."step" ~ '^(platform|hr|gst|ops|accounts|crm|stock|payroll|purchasing|sales|service)\.[a-z][a-z0-9_-]*$'),
	CONSTRAINT "ck_import_runs_status" CHECK ("radcore"."import_runs"."status" in ('queued', 'checked', 'refused', 'committed')),
	CONSTRAINT "ck_import_runs_done" CHECK ("radcore"."import_runs"."status" not in ('checked', 'committed')
    or ("radcore"."import_runs"."sha256" is not null and "radcore"."import_runs"."sha256" ~ '^[0-9a-f]{64}$' and "radcore"."import_runs"."rows" is not null and "radcore"."import_runs"."rows" >= 0))
);
--> statement-breakpoint
ALTER TABLE "radcore"."import_runs" ADD CONSTRAINT "import_runs_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "radcore"."files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_import_runs_step" ON "radcore"."import_runs" USING btree ("step","status");--> statement-breakpoint
CREATE INDEX "ix_import_runs_file" ON "radcore"."import_runs" USING btree ("file_id");--> statement-breakpoint
-- A record people make: audited, with the who-and-when stamp (ADR-005 §5, §7c). A problem names a cell's row and column
-- and may quote what was typed there, so its changes are recorded as redacted, as an export's filter is.
SELECT radcore.audit_attach('import_runs', keep => array['step', 'file_id', 'commit', 'status', 'sha256', 'rows'], redact => array['problems']);
