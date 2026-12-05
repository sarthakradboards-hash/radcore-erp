CREATE TABLE "radcore"."routines" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"assignee" text NOT NULL,
	"every" text NOT NULL,
	"on_day" smallint,
	"starts_on" date NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "ck_routines_title" CHECK (char_length("radcore"."routines"."title") <= 200),
	CONSTRAINT "ck_routines_assignee" CHECK ("radcore"."routines"."assignee" ~ '^user:[0-9a-f-]{36}$'),
	CONSTRAINT "ck_routines_every" CHECK ("radcore"."routines"."every" in ('daily', 'weekly', 'monthly')),
	CONSTRAINT "ck_routines_on_day" CHECK (case "radcore"."routines"."every" when 'daily' then "radcore"."routines"."on_day" is null when 'weekly' then "radcore"."routines"."on_day" between 1 and 7
    else "radcore"."routines"."on_day" between 1 and 31 end)
);
--> statement-breakpoint
ALTER TABLE "radcore"."tasks" ADD COLUMN "routine_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."tasks" ADD CONSTRAINT "tasks_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "radcore"."routines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_tasks_routine_due" ON "radcore"."tasks" USING btree ("routine_id","due_on") WHERE "radcore"."tasks"."routine_id" is not null;
--> statement-breakpoint
-- RAD-192 (M6-O1; ADR-012 §4): routines, audited, and tasks again with the routine that made each. Never deleted (D-12).
SELECT radcore.audit_attach('routines', keep => array['title', 'assignee', 'every', 'on_day', 'starts_on', 'active']);
--> statement-breakpoint
SELECT radcore.audit_attach('tasks', keep => array['title', 'owner', 'status', 'due_on', 'done_at', 'done_by', 'project_id', 'routine_id']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.routines FROM radcore_app;
--> statement-breakpoint
-- routines:setup for admin, owner and operations, and their templates too (RAD-83).
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT g.role, 'routines:setup', 'all' FROM (VALUES ('admin'), ('owner'), ('operations')) AS g(role)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT role, permission, scope FROM radcore.role_grants WHERE permission = 'routines:setup' AND role IN (SELECT role FROM radcore.role_templates)
ON CONFLICT DO NOTHING;
