CREATE TABLE "radcore"."esic_rates" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"effective_from" date NOT NULL,
	"employee_rate" numeric(9, 6) NOT NULL,
	"employer_rate" numeric(9, 6) NOT NULL,
	"wage_limit" numeric(18, 2) NOT NULL,
	"confirmed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ck_esic_rates_employee_rate" CHECK ("radcore"."esic_rates"."employee_rate" between 0 and 100 and "radcore"."esic_rates"."employee_rate" <> 'NaN'),
	CONSTRAINT "ck_esic_rates_employer_rate" CHECK ("radcore"."esic_rates"."employer_rate" between 0 and 100 and "radcore"."esic_rates"."employer_rate" <> 'NaN'),
	CONSTRAINT "ck_esic_rates_wage_limit" CHECK ("radcore"."esic_rates"."wage_limit" >= 0 and "radcore"."esic_rates"."wage_limit" <> 'NaN')
);
--> statement-breakpoint
CREATE TABLE "radcore"."lwf_rates" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"state" char(2) NOT NULL,
	"effective_from" date NOT NULL,
	"employee_amount" numeric(18, 2) NOT NULL,
	"employer_amount" numeric(18, 2) NOT NULL,
	"months" text NOT NULL,
	"confirmed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ck_lwf_rates_employee_amount" CHECK ("radcore"."lwf_rates"."employee_amount" >= 0 and "radcore"."lwf_rates"."employee_amount" <> 'NaN'),
	CONSTRAINT "ck_lwf_rates_employer_amount" CHECK ("radcore"."lwf_rates"."employer_amount" >= 0 and "radcore"."lwf_rates"."employer_amount" <> 'NaN'),
	CONSTRAINT "ck_lwf_rates_months" CHECK ("radcore"."lwf_rates"."months" ~ '^([1-9]|1[0-2])(,([1-9]|1[0-2]))*$')
);
--> statement-breakpoint
CREATE TABLE "radcore"."pf_rates" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"effective_from" date NOT NULL,
	"employee_rate" numeric(9, 6) NOT NULL,
	"employer_epf_rate" numeric(9, 6) NOT NULL,
	"employer_eps_rate" numeric(9, 6) NOT NULL,
	"edli_rate" numeric(9, 6) NOT NULL,
	"admin_rate" numeric(9, 6) NOT NULL,
	"wage_ceiling" numeric(18, 2) NOT NULL,
	"confirmed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ck_pf_rates_employee_rate" CHECK ("radcore"."pf_rates"."employee_rate" between 0 and 100 and "radcore"."pf_rates"."employee_rate" <> 'NaN'),
	CONSTRAINT "ck_pf_rates_employer_epf_rate" CHECK ("radcore"."pf_rates"."employer_epf_rate" between 0 and 100 and "radcore"."pf_rates"."employer_epf_rate" <> 'NaN'),
	CONSTRAINT "ck_pf_rates_employer_eps_rate" CHECK ("radcore"."pf_rates"."employer_eps_rate" between 0 and 100 and "radcore"."pf_rates"."employer_eps_rate" <> 'NaN'),
	CONSTRAINT "ck_pf_rates_edli_rate" CHECK ("radcore"."pf_rates"."edli_rate" between 0 and 100 and "radcore"."pf_rates"."edli_rate" <> 'NaN'),
	CONSTRAINT "ck_pf_rates_admin_rate" CHECK ("radcore"."pf_rates"."admin_rate" between 0 and 100 and "radcore"."pf_rates"."admin_rate" <> 'NaN'),
	CONSTRAINT "ck_pf_rates_wage_ceiling" CHECK ("radcore"."pf_rates"."wage_ceiling" >= 0 and "radcore"."pf_rates"."wage_ceiling" <> 'NaN')
);
--> statement-breakpoint
CREATE TABLE "radcore"."pt_slabs" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"state" char(2) NOT NULL,
	"effective_from" date NOT NULL,
	"gross_from" numeric(18, 2) NOT NULL,
	"gross_to" numeric(18, 2),
	"amount" numeric(18, 2) NOT NULL,
	"february_amount" numeric(18, 2),
	"confirmed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ck_pt_slabs_gross_from" CHECK ("radcore"."pt_slabs"."gross_from" >= 0 and "radcore"."pt_slabs"."gross_from" <> 'NaN'),
	CONSTRAINT "ck_pt_slabs_gross_to" CHECK ("radcore"."pt_slabs"."gross_to" >= 0 and "radcore"."pt_slabs"."gross_to" <> 'NaN'),
	CONSTRAINT "ck_pt_slabs_amount" CHECK ("radcore"."pt_slabs"."amount" >= 0 and "radcore"."pt_slabs"."amount" <> 'NaN'),
	CONSTRAINT "ck_pt_slabs_february_amount" CHECK ("radcore"."pt_slabs"."february_amount" >= 0 and "radcore"."pt_slabs"."february_amount" <> 'NaN'),
	CONSTRAINT "ck_pt_slabs_range" CHECK ("radcore"."pt_slabs"."gross_to" is null or "radcore"."pt_slabs"."gross_to" >= "radcore"."pt_slabs"."gross_from")
);
--> statement-breakpoint
ALTER TABLE "radcore"."payslips" DROP CONSTRAINT "ck_payslips_sum";--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "pan" text;--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "uan" text;--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "esic_number" text;--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "eps_member" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "pt_exempt" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."attendance_days" ADD COLUMN "leave_halves" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payroll_months" ADD COLUMN "preparers" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payroll_months" ADD COLUMN "approvers" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "pf_employee" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "esic_employee" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "pt" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "lwf_employee" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "pf_epf" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "pf_eps" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "pf_edli" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "pf_admin" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "esic_employer" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "lwf_employer" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_esic_rates_from" ON "radcore"."esic_rates" USING btree ("effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_lwf_rates_from" ON "radcore"."lwf_rates" USING btree ("state","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pf_rates_from" ON "radcore"."pf_rates" USING btree ("effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_pt_slabs_from" ON "radcore"."pt_slabs" USING btree ("state","effective_from","gross_from");--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "ck_employees_pan" CHECK (char_length("radcore"."employees"."pan") <= 10);--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "ck_employees_uan" CHECK (char_length("radcore"."employees"."uan") <= 12);--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "ck_employees_esic_number" CHECK (char_length("radcore"."employees"."esic_number") <= 17);--> statement-breakpoint
ALTER TABLE "radcore"."attendance_days" ADD CONSTRAINT "ck_attendance_days_leave_halves" CHECK ("radcore"."attendance_days"."leave_halves" between 0 and 1);--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_pf_employee" CHECK ("radcore"."payslips"."pf_employee" >= 0 and "radcore"."payslips"."pf_employee" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_esic_employee" CHECK ("radcore"."payslips"."esic_employee" >= 0 and "radcore"."payslips"."esic_employee" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_pt" CHECK ("radcore"."payslips"."pt" >= 0 and "radcore"."payslips"."pt" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_lwf_employee" CHECK ("radcore"."payslips"."lwf_employee" >= 0 and "radcore"."payslips"."lwf_employee" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_pf_epf" CHECK ("radcore"."payslips"."pf_epf" >= 0 and "radcore"."payslips"."pf_epf" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_pf_eps" CHECK ("radcore"."payslips"."pf_eps" >= 0 and "radcore"."payslips"."pf_eps" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_pf_edli" CHECK ("radcore"."payslips"."pf_edli" >= 0 and "radcore"."payslips"."pf_edli" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_pf_admin" CHECK ("radcore"."payslips"."pf_admin" >= 0 and "radcore"."payslips"."pf_admin" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_esic_employer" CHECK ("radcore"."payslips"."esic_employer" >= 0 and "radcore"."payslips"."esic_employer" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_lwf_employer" CHECK ("radcore"."payslips"."lwf_employer" >= 0 and "radcore"."payslips"."lwf_employer" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_sum" CHECK ("radcore"."payslips"."net" = "radcore"."payslips"."basic" + "radcore"."payslips"."hra" + "radcore"."payslips"."other_allowances" + "radcore"."payslips"."adjustment" - "radcore"."payslips"."tds" - "radcore"."payslips"."advance_recovered"
    - "radcore"."payslips"."pf_employee" - "radcore"."payslips"."esic_employee" - "radcore"."payslips"."pt" - "radcore"."payslips"."lwf_employee");--> statement-breakpoint
-- RAD-217 (ADR-014 §8, D-13): the statutory tables are audited and kept, never deleted; a figure on a payslip stays redacted
-- (D-20) and the employee's PAN, UAN and ESIC number are redacted like their phone (RAD-40).
SELECT radcore.audit_attach('pf_rates', keep => array['effective_from', 'employee_rate', 'employer_epf_rate', 'employer_eps_rate', 'edli_rate', 'admin_rate', 'wage_ceiling', 'confirmed']);
--> statement-breakpoint
SELECT radcore.audit_attach('esic_rates', keep => array['effective_from', 'employee_rate', 'employer_rate', 'wage_limit', 'confirmed']);
--> statement-breakpoint
SELECT radcore.audit_attach('pt_slabs', keep => array['state', 'effective_from', 'gross_from', 'gross_to', 'amount', 'february_amount', 'confirmed']);
--> statement-breakpoint
SELECT radcore.audit_attach('lwf_rates', keep => array['state', 'effective_from', 'employee_amount', 'employer_amount', 'months', 'confirmed']);
--> statement-breakpoint
SELECT radcore.audit_attach('employees', keep => array['code', 'name', 'designation', 'joined_on', 'active', 'code_key', 'department', 'manager_id',
  'work_state', 'user_id', 'eps_member', 'pt_exempt'], redact => array['phone', 'email', 'pan', 'uan', 'esic_number']);
--> statement-breakpoint
SELECT radcore.audit_attach('payslips', keep => array['month_id', 'employee_id', 'paid_halves', 'adjustment_reason', 'batch_id'],
  redact => array['basic', 'hra', 'other_allowances', 'adjustment', 'tds', 'advance_recovered', 'net', 'pf_employee', 'esic_employee', 'pt', 'lwf_employee',
    'pf_epf', 'pf_eps', 'pf_edli', 'pf_admin', 'esic_employer', 'lwf_employer'], owner => 'month_id', owner_table => 'payroll_months');
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.pf_rates, radcore.esic_rates, radcore.pt_slabs, radcore.lwf_rates FROM radcore_app;
--> statement-breakpoint
-- payroll:setup (admin only, a catalogue key with onlyRoles) and the new payable, Labour Welfare Fund Payable (lib-common's SYSTEM_ACCOUNTS).
INSERT INTO radcore.role_grants (role, permission, scope) VALUES ('admin', 'payroll:setup', 'all') ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope) VALUES ('admin', 'payroll:setup', 'all') ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.accounts (system_key, name, type, control_kind) VALUES ('lwf_payable', 'Labour Welfare Fund Payable', 'liability', 'payroll');
--> statement-breakpoint
-- The starting figures, every row unchecked until the labour adviser confirms it (D-14): the central PF and ESIC rates, and
-- the professional tax and LWF of the states a first business is likely in.
SELECT set_config('app.principal', 'system:migrate', true);
--> statement-breakpoint
INSERT INTO radcore.pf_rates (effective_from, employee_rate, employer_epf_rate, employer_eps_rate, edli_rate, admin_rate, wage_ceiling)
VALUES ('2014-09-01', 12, 3.67, 8.33, 0.5, 0.5, 15000);
--> statement-breakpoint
INSERT INTO radcore.esic_rates (effective_from, employee_rate, employer_rate, wage_limit) VALUES ('2019-07-01', 0.75, 3.25, 21000);
--> statement-breakpoint
INSERT INTO radcore.pt_slabs (state, effective_from, gross_from, gross_to, amount, february_amount) VALUES
  ('27', '2000-04-01', 0, 7500, 0, NULL), ('27', '2000-04-01', 7500.01, 10000, 175, NULL), ('27', '2000-04-01', 10000.01, NULL, 200, 300),
  ('29', '2000-04-01', 0, 24999.99, 0, NULL), ('29', '2000-04-01', 25000, NULL, 200, 300),
  ('36', '2000-04-01', 0, 15000, 0, NULL), ('36', '2000-04-01', 15000.01, 20000, 150, NULL), ('36', '2000-04-01', 20000.01, NULL, 200, NULL);
--> statement-breakpoint
INSERT INTO radcore.lwf_rates (state, effective_from, employee_amount, employer_amount, months) VALUES
  ('27', '2000-04-01', 25, 75, '6,12'), ('29', '2000-04-01', 20, 40, '12'), ('36', '2000-04-01', 2, 5, '12');
--> statement-breakpoint
SELECT radcore.audit_attach('payroll_months', keep => array['month', 'kind', 'status', 'rules', 'prepared_by', 'approved_by', 'entry_id', 'reopened_because', 'preparers', 'approvers']);
--> statement-breakpoint
SELECT radcore.audit_attach('attendance_days', keep => array['employee_id', 'day', 'status', 'source', 'clock_in', 'clock_out', 'late', 'unpaid_halves', 'leave_halves']);
--> statement-breakpoint
-- PAN, UAN and the ESIC number are personal identity: the read-only login keeps the rest of employees (RAD-40).
REVOKE SELECT ON radcore.employees FROM radcore_read;
--> statement-breakpoint
GRANT SELECT ("created_at", "created_by", "updated_at", "updated_by", "id", "code", "name", "phone", "email", "designation", "joined_on", "active", "code_key",
  "department", "manager_id", "work_state", "user_id", "eps_member", "pt_exempt") ON "radcore"."employees" TO radcore_read;
