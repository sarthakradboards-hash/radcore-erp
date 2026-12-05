CREATE TABLE "radcore"."projects" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"owner" text NOT NULL,
	"closed_at" timestamp with time zone,
	"name_key" text GENERATED ALWAYS AS (upper(btrim(name))) STORED NOT NULL,
	CONSTRAINT "ck_projects_name" CHECK (char_length("radcore"."projects"."name") <= 120),
	CONSTRAINT "ck_projects_owner" CHECK ("radcore"."projects"."owner" ~ '^user:[0-9a-f-]{36}$')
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
	"project_id" uuid,
	CONSTRAINT "ck_tasks_title" CHECK (char_length("radcore"."tasks"."title") <= 200),
	CONSTRAINT "ck_tasks_owner" CHECK ("radcore"."tasks"."owner" ~ '^user:[0-9a-f-]{36}$'),
	CONSTRAINT "ck_tasks_status" CHECK ("radcore"."tasks"."status" in ('todo', 'doing', 'done')),
	CONSTRAINT "ck_tasks_done" CHECK (("radcore"."tasks"."status" = 'done') = ("radcore"."tasks"."done_at" is not null) and ("radcore"."tasks"."done_at" is null) = ("radcore"."tasks"."done_by" is null))
);
--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."tasks" ADD CONSTRAINT "tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "radcore"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_projects_open_name" ON "radcore"."projects" USING btree ("name_key") WHERE "radcore"."projects"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "ix_tasks_owner_status" ON "radcore"."tasks" USING btree ("owner","status","due_on");--> statement-breakpoint
CREATE INDEX "ix_tasks_project_status" ON "radcore"."tasks" USING btree ("project_id","status","due_on");--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate') or "radcore"."role_templates"."scope" = 'all'));
--> statement-breakpoint
-- RAD-193 (M6-O2; the architect, 5 Dec): tasks and projects, audited in full. Nothing is deleted from either (D-12): a
-- task is moved to done, a project closed.
SELECT radcore.audit_attach('projects', keep => array['name', 'owner', 'closed_at', 'name_key']);
--> statement-breakpoint
SELECT radcore.audit_attach('tasks', keep => array['title', 'owner', 'status', 'due_on', 'done_at', 'done_by', 'project_id']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.projects, radcore.tasks FROM radcore_app;
--> statement-breakpoint
-- tasks:read and tasks:write: every role at its own, admin, owner and operations at all. tasks:allocate (all-only; the role-scope
-- CHECKs above list it): those three. Each role's template too (RAD-83).
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT r.key, k.permission, CASE WHEN r.key IN ('admin', 'owner', 'operations') THEN 'all' ELSE 'own' END
FROM radcore.roles r CROSS JOIN (VALUES ('tasks:read'), ('tasks:write')) AS k(permission)
WHERE r.key IN (SELECT role FROM radcore.role_templates)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT g.role, 'tasks:allocate', 'all' FROM (VALUES ('admin'), ('owner'), ('operations')) AS g(role)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT role, permission, scope FROM radcore.role_grants WHERE permission IN ('tasks:read', 'tasks:write', 'tasks:allocate')
  AND role IN (SELECT role FROM radcore.role_templates)
ON CONFLICT DO NOTHING;
