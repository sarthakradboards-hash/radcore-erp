CREATE TABLE "radcore"."month_locks" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month" text NOT NULL,
	"closed" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "radcore"."payroll_batches" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"count" integer NOT NULL,
	"total" numeric(18, 2) NOT NULL,
	"entry_id" uuid NOT NULL,
	CONSTRAINT "ck_payroll_batches_total" CHECK ("radcore"."payroll_batches"."total" >= 0 and "radcore"."payroll_batches"."total" <> 'NaN'),
	CONSTRAINT "ck_payroll_batches_count" CHECK ("radcore"."payroll_batches"."count" > 0)
);
--> statement-breakpoint
CREATE TABLE "radcore"."payroll_months" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month" text NOT NULL,
	"kind" text DEFAULT 'regular' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"rules" jsonb NOT NULL,
	"prepared_by" text NOT NULL,
	"approved_by" text,
	"entry_id" uuid,
	"reopened_because" text,
	CONSTRAINT "ck_payroll_months_reopened_because" CHECK (char_length("radcore"."payroll_months"."reopened_because") <= 500),
	CONSTRAINT "ck_payroll_months_month" CHECK ("radcore"."payroll_months"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "ck_payroll_months_kind" CHECK ("radcore"."payroll_months"."kind" in ('regular', 'final')),
	CONSTRAINT "ck_payroll_months_status" CHECK ("radcore"."payroll_months"."status" in ('open', 'approved', 'paid'))
);
--> statement-breakpoint
CREATE TABLE "radcore"."payslips" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"paid_halves" integer NOT NULL,
	"basic" numeric(18, 2) NOT NULL,
	"hra" numeric(18, 2) NOT NULL,
	"other_allowances" numeric(18, 2) NOT NULL,
	"adjustment" numeric(18, 2) DEFAULT '0' NOT NULL,
	"adjustment_reason" text,
	"tds" numeric(18, 2) DEFAULT '0' NOT NULL,
	"advance_recovered" numeric(18, 2) DEFAULT '0' NOT NULL,
	"net" numeric(18, 2) NOT NULL,
	"batch_id" uuid,
	CONSTRAINT "ck_payslips_basic" CHECK ("radcore"."payslips"."basic" >= 0 and "radcore"."payslips"."basic" <> 'NaN'),
	CONSTRAINT "ck_payslips_hra" CHECK ("radcore"."payslips"."hra" >= 0 and "radcore"."payslips"."hra" <> 'NaN'),
	CONSTRAINT "ck_payslips_other_allowances" CHECK ("radcore"."payslips"."other_allowances" >= 0 and "radcore"."payslips"."other_allowances" <> 'NaN'),
	CONSTRAINT "ck_payslips_adjustment" CHECK ("radcore"."payslips"."adjustment" <> 'NaN'),
	CONSTRAINT "ck_payslips_adjustment_reason" CHECK (char_length("radcore"."payslips"."adjustment_reason") <= 300),
	CONSTRAINT "ck_payslips_tds" CHECK ("radcore"."payslips"."tds" >= 0 and "radcore"."payslips"."tds" <> 'NaN'),
	CONSTRAINT "ck_payslips_advance_recovered" CHECK ("radcore"."payslips"."advance_recovered" >= 0 and "radcore"."payslips"."advance_recovered" <> 'NaN'),
	CONSTRAINT "ck_payslips_net" CHECK ("radcore"."payslips"."net" >= 0 and "radcore"."payslips"."net" <> 'NaN'),
	CONSTRAINT "ck_payslips_halves" CHECK ("radcore"."payslips"."paid_halves" between 0 and 62),
	CONSTRAINT "ck_payslips_reason" CHECK ("radcore"."payslips"."adjustment" = 0 or "radcore"."payslips"."adjustment_reason" is not null),
	CONSTRAINT "ck_payslips_sum" CHECK ("radcore"."payslips"."net" = "radcore"."payslips"."basic" + "radcore"."payslips"."hra" + "radcore"."payslips"."other_allowances" + "radcore"."payslips"."adjustment" - "radcore"."payslips"."tds" - "radcore"."payslips"."advance_recovered")
);
--> statement-breakpoint
CREATE TABLE "radcore"."salary_advances" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"given_on" date NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"per_month" numeric(18, 2) NOT NULL,
	"entry_id" uuid NOT NULL,
	CONSTRAINT "ck_salary_advances_amount" CHECK ("radcore"."salary_advances"."amount" >= 0 and "radcore"."salary_advances"."amount" <> 'NaN'),
	CONSTRAINT "ck_salary_advances_per_month" CHECK ("radcore"."salary_advances"."per_month" >= 0 and "radcore"."salary_advances"."per_month" <> 'NaN'),
	CONSTRAINT "ck_salary_advances_rate" CHECK ("radcore"."salary_advances"."amount" > 0 and "radcore"."salary_advances"."per_month" > 0 and "radcore"."salary_advances"."per_month" <= "radcore"."salary_advances"."amount")
);
--> statement-breakpoint
ALTER TABLE "radcore"."attendance_days" ADD COLUMN "unpaid_halves" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payroll_batches" ADD CONSTRAINT "payroll_batches_month_id_payroll_months_id_fk" FOREIGN KEY ("month_id") REFERENCES "radcore"."payroll_months"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "payslips_month_id_payroll_months_id_fk" FOREIGN KEY ("month_id") REFERENCES "radcore"."payroll_months"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "payslips_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "payslips_batch_id_payroll_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "radcore"."payroll_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."salary_advances" ADD CONSTRAINT "salary_advances_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_month_locks_month" ON "radcore"."month_locks" USING btree ("month");--> statement-breakpoint
CREATE INDEX "ix_payroll_batches_month" ON "radcore"."payroll_batches" USING btree ("month_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payroll_months_month" ON "radcore"."payroll_months" USING btree ("month","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payslips_month_employee" ON "radcore"."payslips" USING btree ("month_id","employee_id");--> statement-breakpoint
CREATE INDEX "ix_payslips_employee" ON "radcore"."payslips" USING btree ("employee_id");--> statement-breakpoint
CREATE INDEX "ix_payslips_batch" ON "radcore"."payslips" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "ix_salary_advances_employee" ON "radcore"."salary_advances" USING btree ("employee_id");--> statement-breakpoint
ALTER TABLE "radcore"."attendance_days" ADD CONSTRAINT "ck_attendance_days_unpaid" CHECK ("radcore"."attendance_days"."unpaid_halves" between 0 and 2);
--> statement-breakpoint
-- RAD-216 (ADR-014 §6, D-20): payroll months, payslips, advances and batches are audited, with every figure redacted;
-- kept, never deleted (D-12). A payslip is a part of its month (ADR-001 §8b), so approving a month finds everyone who
-- changed one since it was asked for (RC-037).
SELECT radcore.audit_attach('payroll_months', keep => array['month', 'kind', 'status', 'rules', 'prepared_by', 'approved_by', 'entry_id', 'reopened_because']);
--> statement-breakpoint
SELECT radcore.audit_attach('payslips', keep => array['month_id', 'employee_id', 'paid_halves', 'adjustment_reason', 'batch_id'],
  redact => array['basic', 'hra', 'other_allowances', 'adjustment', 'tds', 'advance_recovered', 'net'], owner => 'month_id', owner_table => 'payroll_months');
--> statement-breakpoint
SELECT radcore.audit_attach('salary_advances', keep => array['employee_id', 'given_on', 'entry_id'], redact => array['amount', 'per_month']);
--> statement-breakpoint
SELECT radcore.audit_attach('payroll_batches', keep => array['month_id', 'account_id', 'count', 'entry_id'], redact => array['total']);
--> statement-breakpoint
SELECT radcore.audit_attach('month_locks', keep => array['month', 'closed']);
--> statement-breakpoint
SELECT radcore.audit_attach('attendance_days', keep => array['employee_id', 'day', 'status', 'source', 'clock_in', 'clock_out', 'late', 'unpaid_halves']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.payroll_months, radcore.payslips, radcore.salary_advances, radcore.payroll_batches, radcore.month_locks FROM radcore_app;
--> statement-breakpoint
INSERT INTO radcore.role_grants (role, permission, scope) SELECT r, 'payroll:approve', 'all' FROM unnest(array['admin', 'owner']) AS r ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_grants (role, permission, scope) SELECT r, 'payroll:pay', 'all' FROM unnest(array['admin', 'accounts']) AS r ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope) SELECT role, permission, scope FROM radcore.role_grants WHERE permission IN ('payroll:approve', 'payroll:pay') ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- D-20: the read-only login never reads a figure (RAD-40); it keeps the rest.
REVOKE SELECT ON radcore.payslips, radcore.salary_advances, radcore.payroll_batches FROM radcore_read;
--> statement-breakpoint
GRANT SELECT ("id", "month_id", "employee_id", "paid_halves", "adjustment_reason", "batch_id", "created_at", "created_by", "updated_at", "updated_by") ON "radcore"."payslips" TO radcore_read;
--> statement-breakpoint
GRANT SELECT ("id", "employee_id", "given_on", "entry_id", "created_at", "created_by", "updated_at", "updated_by") ON "radcore"."salary_advances" TO radcore_read;
--> statement-breakpoint
GRANT SELECT ("id", "month_id", "account_id", "count", "entry_id", "created_at", "created_by", "updated_at", "updated_by") ON "radcore"."payroll_batches" TO radcore_read;
