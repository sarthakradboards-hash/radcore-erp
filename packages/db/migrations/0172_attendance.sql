CREATE TABLE "radcore"."attendance_corrections" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"day_id" uuid NOT NULL,
	"before" text,
	"after" text NOT NULL,
	"before_late" boolean,
	"after_late" boolean NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "ck_attendance_corrections_reason" CHECK (char_length("radcore"."attendance_corrections"."reason") <= 500)
);
--> statement-breakpoint
CREATE TABLE "radcore"."attendance_days" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"day" date NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"clock_in" timestamp with time zone,
	"clock_out" timestamp with time zone,
	"late" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ck_attendance_days_status" CHECK ("radcore"."attendance_days"."status" in ('present', 'half_day', 'absent', 'leave', 'holiday', 'weekly_off')),
	CONSTRAINT "ck_attendance_days_source" CHECK ("radcore"."attendance_days"."source" in ('clock', 'hr')),
	CONSTRAINT "ck_attendance_days_out" CHECK ("radcore"."attendance_days"."clock_out" is null or ("radcore"."attendance_days"."clock_in" is not null and "radcore"."attendance_days"."clock_out" >= "radcore"."attendance_days"."clock_in"))
);
--> statement-breakpoint
CREATE TABLE "radcore"."holidays" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"day" date NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "ck_holidays_name" CHECK (char_length("radcore"."holidays"."name") <= 80)
);
--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."attendance_corrections" ADD CONSTRAINT "attendance_corrections_day_id_attendance_days_id_fk" FOREIGN KEY ("day_id") REFERENCES "radcore"."attendance_days"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."attendance_days" ADD CONSTRAINT "attendance_days_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_attendance_corrections_day" ON "radcore"."attendance_corrections" USING btree ("day_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_attendance_days_day" ON "radcore"."attendance_days" USING btree ("employee_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_holidays_day" ON "radcore"."holidays" USING btree ("day");--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'attendance:read', 'attendance:write') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'attendance:read', 'attendance:write') or "radcore"."role_templates"."scope" = 'all'));
--> statement-breakpoint
-- RAD-214 (ADR-014 §4, §11): attendance is audited and kept, never deleted (D-12). attendance:read for admin, owner and
-- HR; attendance:write for admin and HR; hr:setup (the holidays) for admin.
SELECT radcore.audit_attach('attendance_days', keep => array['employee_id', 'day', 'status', 'source', 'clock_in', 'clock_out', 'late']);
--> statement-breakpoint
SELECT radcore.audit_attach('attendance_corrections', keep => array['day_id', 'before', 'after', 'before_late', 'after_late', 'reason']);
--> statement-breakpoint
SELECT radcore.audit_attach('holidays', keep => array['day', 'name']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.attendance_days, radcore.attendance_corrections FROM radcore_app;
--> statement-breakpoint
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT r, 'attendance:read', 'all' FROM unnest(array['admin', 'owner', 'hr']) AS r
UNION ALL SELECT r, 'attendance:write', 'all' FROM unnest(array['admin', 'hr']) AS r
UNION ALL SELECT 'admin', 'hr:setup', 'all'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope) SELECT role, permission, scope FROM radcore.role_grants
WHERE permission IN ('attendance:read', 'attendance:write', 'hr:setup') ON CONFLICT DO NOTHING;
