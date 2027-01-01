CREATE TABLE "radcore"."manual_journals" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_date" date NOT NULL,
	"reason" text NOT NULL,
	"lines" jsonb NOT NULL,
	"applied_at" timestamp with time zone,
	CONSTRAINT "ck_manual_journals_reason" CHECK (char_length("radcore"."manual_journals"."reason") <= 500)
);
--> statement-breakpoint
-- D-106 (RAD-278): a person's manual journal waits for approval. Written once; its approval only stamps applied_at,
-- UPDATE on that column alone, which also lets the service lock the row FOR UPDATE.
REVOKE UPDATE, DELETE, TRUNCATE ON radcore.manual_journals FROM radcore_app;
--> statement-breakpoint
GRANT UPDATE (applied_at) ON radcore.manual_journals TO radcore_app;
--> statement-breakpoint
SELECT radcore.audit_attach('manual_journals', keep => array['business_date', 'reason', 'lines', 'applied_at']);
--> statement-breakpoint
INSERT INTO radcore.role_grants (role, permission, scope)
VALUES ('admin', 'journal:approve', 'all'), ('owner', 'journal:approve', 'all'), ('accounts', 'journal:approve', 'all')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
VALUES ('admin', 'journal:approve', 'all'), ('owner', 'journal:approve', 'all'), ('accounts', 'journal:approve', 'all')
ON CONFLICT DO NOTHING;
