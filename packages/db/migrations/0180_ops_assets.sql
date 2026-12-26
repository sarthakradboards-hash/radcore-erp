CREATE TABLE "radcore"."assets" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"serial" text,
	"place" text,
	"bought_on" date,
	"value" numeric(18, 2),
	"holder" text,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "ck_assets_name" CHECK (char_length("radcore"."assets"."name") <= 100),
	CONSTRAINT "ck_assets_serial" CHECK (char_length("radcore"."assets"."serial") <= 60),
	CONSTRAINT "ck_assets_place" CHECK (char_length("radcore"."assets"."place") <= 120),
	CONSTRAINT "ck_assets_value" CHECK ("radcore"."assets"."value" >= 0 and "radcore"."assets"."value" <> 'NaN'),
	CONSTRAINT "ck_assets_holder" CHECK ("radcore"."assets"."holder" ~ '^user:[0-9a-f-]{36}$')
);
--> statement-breakpoint
CREATE TABLE "radcore"."maintenance_plans" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_id" uuid NOT NULL,
	"title" text NOT NULL,
	"every" smallint NOT NULL,
	"unit" text NOT NULL,
	"assignee" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "ck_maintenance_plans_title" CHECK (char_length("radcore"."maintenance_plans"."title") <= 90),
	CONSTRAINT "ck_plans_every" CHECK ("radcore"."maintenance_plans"."every" between 1 and 999),
	CONSTRAINT "ck_plans_unit" CHECK ("radcore"."maintenance_plans"."unit" in ('days', 'weeks', 'months')),
	CONSTRAINT "ck_plans_assignee" CHECK ("radcore"."maintenance_plans"."assignee" ~ '^user:[0-9a-f-]{36}$')
);
--> statement-breakpoint
ALTER TABLE "radcore"."tasks" ADD COLUMN "maintenance_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."tasks" ADD COLUMN "done_note" text;--> statement-breakpoint
ALTER TABLE "radcore"."maintenance_plans" ADD CONSTRAINT "maintenance_plans_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "radcore"."assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."tasks" ADD CONSTRAINT "tasks_maintenance_id_maintenance_plans_id_fk" FOREIGN KEY ("maintenance_id") REFERENCES "radcore"."maintenance_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_plans_asset" ON "radcore"."maintenance_plans" USING btree ("asset_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_tasks_maintenance_open" ON "radcore"."tasks" USING btree ("maintenance_id") WHERE "radcore"."tasks"."status" <> 'done';--> statement-breakpoint
ALTER TABLE "radcore"."tasks" ADD CONSTRAINT "ck_tasks_done_note" CHECK (char_length("radcore"."tasks"."done_note") <= 500);
--> statement-breakpoint
SELECT radcore.audit_attach('assets', keep => array['name', 'serial', 'place', 'bought_on', 'value', 'holder', 'active']);
--> statement-breakpoint
SELECT radcore.audit_attach('maintenance_plans', keep => array['asset_id', 'title', 'every', 'unit', 'assignee', 'active']);
--> statement-breakpoint
SELECT radcore.audit_attach('tasks', keep => array['title', 'owner', 'status', 'due_on', 'done_at', 'done_by', 'project_id', 'routine_id', 'maintenance_id', 'done_note']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.assets, radcore.maintenance_plans FROM radcore_app;
--> statement-breakpoint
-- assets:setup for admin, owner and operations, and their templates too (RAD-83).
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT g.role, 'assets:setup', 'all' FROM (VALUES ('admin'), ('owner'), ('operations')) AS g(role)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT role, permission, scope FROM radcore.role_grants WHERE permission = 'assets:setup' AND role IN (SELECT role FROM radcore.role_templates)
ON CONFLICT DO NOTHING;
