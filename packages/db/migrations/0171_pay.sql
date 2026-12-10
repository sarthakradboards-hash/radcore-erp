CREATE TABLE "radcore"."bank_accounts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"holder" text NOT NULL,
	"account_number" text NOT NULL,
	"ifsc" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"live_from" date,
	CONSTRAINT "ck_bank_accounts_holder" CHECK (char_length("radcore"."bank_accounts"."holder") <= 120),
	CONSTRAINT "ck_bank_accounts_account_number" CHECK (char_length("radcore"."bank_accounts"."account_number") <= 18),
	CONSTRAINT "ck_bank_accounts_live" CHECK ("radcore"."bank_accounts"."live_from" is not distinct from (case when "radcore"."bank_accounts"."status" = 'rejected' then null else "radcore"."bank_accounts"."from_date" end)),
	CONSTRAINT "ck_bank_accounts_status" CHECK ("radcore"."bank_accounts"."status" in ('pending', 'approved', 'rejected')),
	CONSTRAINT "ck_bank_accounts_number" CHECK ("radcore"."bank_accounts"."account_number" ~ '^[0-9]{9,18}$'),
	CONSTRAINT "ck_bank_accounts_ifsc" CHECK ("radcore"."bank_accounts"."ifsc" ~ '^[A-Z]{4}0[A-Z0-9]{6}$')
);
--> statement-breakpoint
CREATE TABLE "radcore"."salary_history" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"from_date" date NOT NULL,
	"basic" numeric(18, 2) NOT NULL,
	"hra" numeric(18, 2) NOT NULL,
	"other_allowances" numeric(18, 2) NOT NULL,
	"pf_on_full_basic" boolean NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"live_from" date,
	CONSTRAINT "ck_salary_history_basic" CHECK ("radcore"."salary_history"."basic" >= 0 and "radcore"."salary_history"."basic" <> 'NaN'),
	CONSTRAINT "ck_salary_history_hra" CHECK ("radcore"."salary_history"."hra" >= 0 and "radcore"."salary_history"."hra" <> 'NaN'),
	CONSTRAINT "ck_salary_history_other_allowances" CHECK ("radcore"."salary_history"."other_allowances" >= 0 and "radcore"."salary_history"."other_allowances" <> 'NaN'),
	CONSTRAINT "ck_salary_history_live" CHECK ("radcore"."salary_history"."live_from" is not distinct from (case when "radcore"."salary_history"."status" = 'rejected' then null else "radcore"."salary_history"."from_date" end)),
	CONSTRAINT "ck_salary_history_status" CHECK ("radcore"."salary_history"."status" in ('pending', 'approved', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "radcore"."bank_accounts" ADD CONSTRAINT "bank_accounts_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."salary_history" ADD CONSTRAINT "salary_history_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_bank_accounts_date" ON "radcore"."bank_accounts" USING btree ("employee_id","live_from");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_salary_history_date" ON "radcore"."salary_history" USING btree ("employee_id","live_from");--> statement-breakpoint
-- RAD-213 (ADR-014 §3, D-20): salaries and bank details are audited with their figures and account redacted; kept,
-- never deleted (D-12). pay:write is admin's and owner's only, as pay:read is.
SELECT radcore.audit_attach('salary_history', keep => array['employee_id', 'from_date', 'pf_on_full_basic', 'status', 'live_from'], redact => array['basic', 'hra', 'other_allowances']);
--> statement-breakpoint
SELECT radcore.audit_attach('bank_accounts', keep => array['employee_id', 'from_date', 'status', 'live_from'], redact => array['holder', 'account_number', 'ifsc']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.salary_history, radcore.bank_accounts FROM radcore_app;
--> statement-breakpoint
INSERT INTO radcore.role_grants (role, permission, scope) SELECT r, 'pay:write', 'all' FROM unnest(array['admin', 'owner']) AS r ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope) SELECT role, permission, scope FROM radcore.role_grants WHERE permission = 'pay:write' ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- D-20: the read-only login never reads a figure or an account (RAD-40); it keeps the rest.
REVOKE SELECT ON radcore.salary_history, radcore.bank_accounts FROM radcore_read;
--> statement-breakpoint
GRANT SELECT ("id", "employee_id", "from_date", "pf_on_full_basic", "status", "live_from", "created_at", "created_by", "updated_at", "updated_by") ON "radcore"."salary_history" TO radcore_read;
--> statement-breakpoint
GRANT SELECT ("id", "employee_id", "from_date", "status", "live_from", "created_at", "created_by", "updated_at", "updated_by") ON "radcore"."bank_accounts" TO radcore_read;
