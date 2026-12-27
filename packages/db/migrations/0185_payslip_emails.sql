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
ALTER TABLE "radcore"."payslip_emails" ADD CONSTRAINT "payslip_emails_payslip_id_payslips_id_fk" FOREIGN KEY ("payslip_id") REFERENCES "radcore"."payslips"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payslip_emails_payslip" ON "radcore"."payslip_emails" USING btree ("payslip_id");--> statement-breakpoint
-- RAD-238 (ADR-014 §9): where each payslip's email stands. Holds ids and moments only, never an address or a token; kept, never deleted (D-12).
SELECT radcore.audit_attach('payslip_emails', keep => array['payslip_id', 'queued_at', 'sent_at', 'link_id', 'failure']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.payslip_emails FROM radcore_app;
