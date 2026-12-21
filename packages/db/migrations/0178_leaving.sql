ALTER TABLE "radcore"."payslips" DROP CONSTRAINT "ck_payslips_sum";--> statement-breakpoint
DROP INDEX "radcore"."ux_payroll_months_month";--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "exit_on" date;--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "exit_kind" text;--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "exit_reason" text;--> statement-breakpoint
ALTER TABLE "radcore"."payroll_months" ADD COLUMN "employee_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."payroll_months" ADD COLUMN "through" date;--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD COLUMN "encashment" numeric(18, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."payroll_months" ADD CONSTRAINT "payroll_months_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payroll_months_regular" ON "radcore"."payroll_months" USING btree ("month") WHERE "radcore"."payroll_months"."employee_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payroll_months_final" ON "radcore"."payroll_months" USING btree ("employee_id") WHERE "radcore"."payroll_months"."employee_id" is not null;--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "ck_employees_exit_reason" CHECK (char_length("radcore"."employees"."exit_reason") <= 300);--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "ck_employees_exit" CHECK (("radcore"."employees"."exit_on" is null) = ("radcore"."employees"."exit_kind" is null));--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "ck_employees_exit_kind" CHECK ("radcore"."employees"."exit_kind" in ('resignation', 'termination'));--> statement-breakpoint
ALTER TABLE "radcore"."payroll_months" ADD CONSTRAINT "ck_payroll_months_final" CHECK (("radcore"."payroll_months"."kind" = 'final') = ("radcore"."payroll_months"."employee_id" is not null) and ("radcore"."payroll_months"."employee_id" is null) = ("radcore"."payroll_months"."through" is null));--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_encashment" CHECK ("radcore"."payslips"."encashment" >= 0 and "radcore"."payslips"."encashment" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."payslips" ADD CONSTRAINT "ck_payslips_sum" CHECK ("radcore"."payslips"."net" = "radcore"."payslips"."basic" + "radcore"."payslips"."hra" + "radcore"."payslips"."other_allowances" + "radcore"."payslips"."adjustment" + "radcore"."payslips"."encashment" - "radcore"."payslips"."tds" - "radcore"."payslips"."advance_recovered"
    - "radcore"."payslips"."pf_employee" - "radcore"."payslips"."esic_employee" - "radcore"."payslips"."pt" - "radcore"."payslips"."lwf_employee");
-- RAD-219 (ADR-014 §10): an exit and a final settlement are kept, never deleted (D-12); the audit lists name the new columns, and a
-- payslip's encashment is redacted like every other pay figure (D-20). `through` is a date, not a figure.
--> statement-breakpoint
SELECT radcore.audit_attach('employees', keep => array['code', 'name', 'designation', 'joined_on', 'active', 'code_key', 'department', 'manager_id',
  'work_state', 'user_id', 'eps_member', 'pt_exempt', 'exit_on', 'exit_kind', 'exit_reason'], redact => array['phone', 'email', 'pan', 'uan', 'esic_number']);
--> statement-breakpoint
SELECT radcore.audit_attach('payslips', keep => array['month_id', 'employee_id', 'paid_halves', 'adjustment_reason', 'batch_id'],
  redact => array['basic', 'hra', 'other_allowances', 'adjustment', 'encashment', 'tds', 'advance_recovered', 'net', 'pf_employee', 'esic_employee', 'pt', 'lwf_employee',
    'pf_epf', 'pf_eps', 'pf_edli', 'pf_admin', 'esic_employer', 'lwf_employer'], owner => 'month_id', owner_table => 'payroll_months');
--> statement-breakpoint
SELECT radcore.audit_attach('payroll_months', keep => array['month', 'kind', 'status', 'rules', 'prepared_by', 'approved_by', 'entry_id', 'reopened_because', 'preparers', 'approvers', 'employee_id', 'through']);
