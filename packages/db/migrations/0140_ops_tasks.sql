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
CREATE TABLE "radcore"."tasks" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"owner" text,
	"status" text DEFAULT 'todo' NOT NULL,
	"due_on" date,
	"done_at" timestamp with time zone,
	"done_by" text,
	"routine_id" uuid,
	CONSTRAINT "ck_tasks_title" CHECK (char_length("radcore"."tasks"."title") <= 200),
	CONSTRAINT "ck_tasks_owner" CHECK ("radcore"."tasks"."owner" ~ '^user:[0-9a-f-]{36}$'),
	CONSTRAINT "ck_tasks_status" CHECK ("radcore"."tasks"."status" in ('todo', 'doing', 'done')),
	CONSTRAINT "ck_tasks_done" CHECK (("radcore"."tasks"."status" = 'done') = ("radcore"."tasks"."done_at" is not null) and ("radcore"."tasks"."done_at" is null) = ("radcore"."tasks"."done_by" is null))
);
--> statement-breakpoint
ALTER TABLE "radcore"."tasks" ADD CONSTRAINT "tasks_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "radcore"."routines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_tasks_owner_status" ON "radcore"."tasks" USING btree ("owner","status","due_on");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_tasks_routine_due" ON "radcore"."tasks" USING btree ("routine_id","due_on") WHERE "radcore"."tasks"."routine_id" is not null;
--> statement-breakpoint
-- Audited like every table (ADR-005 §5, §7c). Done stamps who and when, so the trail keeps the board's moves.
SELECT radcore.audit_attach('routines', keep => array['title', 'assignee', 'every', 'on_day', 'starts_on', 'active']);
--> statement-breakpoint
SELECT radcore.audit_attach('tasks', keep => array['title', 'owner', 'status', 'due_on', 'done_at', 'done_by', 'routine_id']);
--> statement-breakpoint
-- RAD-192's keys (the architect, 5 Dec): tasks:read and tasks:write for every role at own, admin, owner and operations at
-- all; routines:setup for those three. Admin holds each key as its own row. The built-in templates get the same (RAD-83).
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT r.role, k.key, CASE WHEN r.role IN ('admin', 'owner', 'operations') THEN 'all' ELSE 'own' END
FROM (SELECT key AS role FROM radcore.roles) r CROSS JOIN (VALUES ('tasks:read'), ('tasks:write')) AS k(key)
UNION ALL SELECT r, 'routines:setup', 'all' FROM unnest(array['admin', 'owner', 'operations']) AS r;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT role, permission, scope FROM radcore.role_grants WHERE permission IN ('tasks:read', 'tasks:write', 'routines:setup');
