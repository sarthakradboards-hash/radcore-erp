CREATE TABLE "radcore"."statutory_payments" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"scheme" text NOT NULL,
	"month" text NOT NULL,
	"business_date" date NOT NULL,
	"account_id" uuid NOT NULL,
	"challan_number" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"posted_entry_id" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"cancel_entry_id" uuid,
	CONSTRAINT "ck_statutory_payments_challan_number" CHECK (char_length("radcore"."statutory_payments"."challan_number") <= 40),
	CONSTRAINT "ck_statutory_payments_amount" CHECK ("radcore"."statutory_payments"."amount" >= 0 and "radcore"."statutory_payments"."amount" <> 'NaN'),
	CONSTRAINT "ck_statutory_payments_cancel_reason" CHECK (char_length("radcore"."statutory_payments"."cancel_reason") <= 500),
	CONSTRAINT "ck_statutory_payments_scheme" CHECK ("radcore"."statutory_payments"."scheme" in ('pf', 'esic', 'pt', 'lwf', 'tds')),
	CONSTRAINT "ck_statutory_payments_month" CHECK ("radcore"."statutory_payments"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "ck_statutory_payments_positive" CHECK ("radcore"."statutory_payments"."amount" > 0),
	CONSTRAINT "ck_statutory_payments_cancelled" CHECK (("radcore"."statutory_payments"."cancelled_at" is null) = ("radcore"."statutory_payments"."cancel_entry_id" is null) and ("radcore"."statutory_payments"."cancelled_at" is null) = ("radcore"."statutory_payments"."cancel_reason" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_statutory_payments_number" ON "radcore"."statutory_payments" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_statutory_payments_challan" ON "radcore"."statutory_payments" USING btree ("scheme","challan_number") WHERE "radcore"."statutory_payments"."cancelled_at" is null;--> statement-breakpoint
CREATE INDEX "ix_statutory_payments_month" ON "radcore"."statutory_payments" USING btree ("month","scheme");--> statement-breakpoint
CREATE INDEX "ix_statutory_payments_page" ON "radcore"."statutory_payments" USING btree ("business_date","created_at","id");--> statement-breakpoint
-- RAD-237 (ADR-014 §7): PF, ESIC, PT, LWF and salary TDS paid over, by challan. Salary TDS is paid here too, as a TDS deposit
-- needs deduction rows that payroll's TDS has not got, so the statutory_payment entry may now post to the tds control accounts.
INSERT INTO radcore.posting_rules (control_kind, entry_kind) VALUES ('tds', 'statutory_payment');--> statement-breakpoint
-- A payment is written once; its posting sets posted_entry_id in the same save and a cancel marks it (as gst_payments, 0126).
REVOKE UPDATE, DELETE, TRUNCATE ON radcore.statutory_payments FROM radcore_app;--> statement-breakpoint
GRANT UPDATE (posted_entry_id, cancelled_at, cancel_reason, cancel_entry_id) ON radcore.statutory_payments TO radcore_app;--> statement-breakpoint
SELECT radcore.audit_attach('statutory_payments', keep => array['number', 'scheme', 'month', 'business_date', 'account_id', 'challan_number',
  'amount', 'posted_entry_id', 'cancelled_at', 'cancel_reason', 'cancel_entry_id']);
