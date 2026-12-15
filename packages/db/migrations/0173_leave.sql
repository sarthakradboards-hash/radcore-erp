CREATE TABLE "radcore"."leave_ledger" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"day" date NOT NULL,
	"halves" integer NOT NULL,
	"why" text NOT NULL,
	"period" text,
	CONSTRAINT "ck_leave_ledger_why" CHECK ("radcore"."leave_ledger"."why" in ('accrual', 'taken', 'lapse')),
	CONSTRAINT "ck_leave_ledger_period" CHECK (("radcore"."leave_ledger"."why" in ('accrual', 'lapse')) = ("radcore"."leave_ledger"."period" is not null))
);
--> statement-breakpoint
CREATE TABLE "radcore"."leave_requests" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"from_day" date NOT NULL,
	"to_day" date NOT NULL,
	"half" boolean DEFAULT false NOT NULL,
	"halves" integer NOT NULL,
	"unpaid_halves" integer DEFAULT 0 NOT NULL,
	"note" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	CONSTRAINT "ck_leave_requests_note" CHECK (char_length("radcore"."leave_requests"."note") <= 300),
	CONSTRAINT "ck_leave_requests_reason" CHECK (char_length("radcore"."leave_requests"."reason") <= 300),
	CONSTRAINT "ck_leave_requests_status" CHECK ("radcore"."leave_requests"."status" in ('pending', 'approved', 'rejected')),
	CONSTRAINT "ck_leave_requests_range" CHECK ("radcore"."leave_requests"."to_day" >= "radcore"."leave_requests"."from_day" and (not "radcore"."leave_requests"."half" or "radcore"."leave_requests"."to_day" = "radcore"."leave_requests"."from_day")),
	CONSTRAINT "ck_leave_requests_halves" CHECK ("radcore"."leave_requests"."halves" > 0 and "radcore"."leave_requests"."unpaid_halves" between 0 and "radcore"."leave_requests"."halves")
);
--> statement-breakpoint
CREATE TABLE "radcore"."leave_types" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"paid" boolean DEFAULT true NOT NULL,
	"days_a_year" integer NOT NULL,
	"accrual" text DEFAULT 'monthly' NOT NULL,
	"carry_cap" integer DEFAULT 0 NOT NULL,
	"encashed" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "ck_leave_types_name" CHECK (char_length("radcore"."leave_types"."name") <= 40),
	CONSTRAINT "ck_leave_types_accrual" CHECK ("radcore"."leave_types"."accrual" in ('monthly', 'yearly')),
	CONSTRAINT "ck_leave_types_days" CHECK ("radcore"."leave_types"."days_a_year" between 0 and 366 and "radcore"."leave_types"."carry_cap" between 0 and 366)
);
--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."leave_ledger" ADD CONSTRAINT "leave_ledger_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."leave_ledger" ADD CONSTRAINT "leave_ledger_type_id_leave_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "radcore"."leave_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."leave_requests" ADD CONSTRAINT "leave_requests_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."leave_requests" ADD CONSTRAINT "leave_requests_type_id_leave_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "radcore"."leave_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_leave_ledger_period" ON "radcore"."leave_ledger" USING btree ("employee_id","type_id","why","period");--> statement-breakpoint
CREATE INDEX "ix_leave_ledger_employee" ON "radcore"."leave_ledger" USING btree ("employee_id","type_id");--> statement-breakpoint
CREATE INDEX "ix_leave_ledger_type" ON "radcore"."leave_ledger" USING btree ("type_id");--> statement-breakpoint
CREATE INDEX "ix_leave_requests_employee" ON "radcore"."leave_requests" USING btree ("employee_id","from_day");--> statement-breakpoint
CREATE INDEX "ix_leave_requests_type" ON "radcore"."leave_requests" USING btree ("type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_leave_types_name" ON "radcore"."leave_types" USING btree ("name");--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'attendance:read', 'attendance:write', 'leave:approve') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'attendance:read', 'attendance:write', 'leave:approve') or "radcore"."role_templates"."scope" = 'all'));
--> statement-breakpoint
-- RAD-215 (ADR-014 §5): leave is audited and kept. The D-14 defaults: Earned (15 a year, monthly, carries up to 45,
-- encashed), Casual (7, no carry) and Sick (7, no carry). leave:approve (all-only) for admin and HR; hr:setup sets the types.
SELECT set_config('app.principal', 'system:migrate', true);
--> statement-breakpoint
INSERT INTO radcore.leave_types (name, paid, days_a_year, accrual, carry_cap, encashed) VALUES
  ('Earned', true, 15, 'monthly', 45, true), ('Casual', true, 7, 'monthly', 0, false), ('Sick', true, 7, 'monthly', 0, false);
--> statement-breakpoint
SELECT radcore.audit_attach('leave_types', keep => array['name', 'paid', 'days_a_year', 'accrual', 'carry_cap', 'encashed', 'active']);
--> statement-breakpoint
SELECT radcore.audit_attach('leave_ledger', keep => array['employee_id', 'type_id', 'day', 'halves', 'why', 'period']);
--> statement-breakpoint
SELECT radcore.audit_attach('leave_requests', keep => array['employee_id', 'type_id', 'from_day', 'to_day', 'half', 'halves', 'unpaid_halves', 'note', 'status', 'reason']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.leave_types, radcore.leave_ledger, radcore.leave_requests FROM radcore_app;
--> statement-breakpoint
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT r, 'leave:approve', 'all' FROM unnest(array['admin', 'hr']) AS r
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope) SELECT role, permission, scope FROM radcore.role_grants
WHERE permission = 'leave:approve' ON CONFLICT DO NOTHING;
