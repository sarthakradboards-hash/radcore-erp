CREATE TABLE "radcore"."payslip_emails" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payslip_id" uuid NOT NULL,
	"queued_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"link_id" uuid,
	"failure" text
);
--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "payslip_email" text;--> statement-breakpoint
ALTER TABLE "radcore"."payslip_emails" ADD CONSTRAINT "payslip_emails_payslip_id_payslips_id_fk" FOREIGN KEY ("payslip_id") REFERENCES "radcore"."payslips"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payslip_emails_payslip" ON "radcore"."payslip_emails" USING btree ("payslip_id");--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "ck_employees_payslip_email" CHECK (char_length("radcore"."employees"."payslip_email") <= 254);--> statement-breakpoint
-- RAD-238 (ADR-014 §9): where each payslip's email stands. Holds ids and moments only, never an address or a token; kept, never deleted (D-12).
SELECT radcore.audit_attach('payslip_emails', keep => array['payslip_id', 'queued_at', 'sent_at', 'link_id', 'failure']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.payslip_emails FROM radcore_app;
--> statement-breakpoint
-- The employee's email as pay:read last confirmed it for payslips is personal data (D-20): redacted in the audit, and closed to the read-only login
-- (its column grants on employees name no new column). Every column employees kept before is kept.
SELECT radcore.audit_attach('employees', keep => array['code', 'name', 'designation', 'joined_on', 'active', 'code_key', 'department', 'manager_id',
  'work_state', 'user_id', 'eps_member', 'pt_exempt', 'exit_on', 'exit_kind', 'exit_reason'], redact => array['phone', 'email', 'pan', 'uan', 'esic_number', 'payslip_email']);
