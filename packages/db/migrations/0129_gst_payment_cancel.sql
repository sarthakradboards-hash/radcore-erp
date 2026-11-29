DROP INDEX "radcore"."ux_gst_payments_cpin";--> statement-breakpoint
ALTER TABLE "radcore"."gst_payments" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "radcore"."gst_payments" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "radcore"."gst_payments" ADD COLUMN "cancel_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."gst_payments" ADD CONSTRAINT "gst_payments_cancel_entry_id_journal_entries_id_fk" FOREIGN KEY ("cancel_entry_id") REFERENCES "radcore"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_gst_payments_cancel_entry" ON "radcore"."gst_payments" USING btree ("cancel_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_gst_payments_cpin" ON "radcore"."gst_payments" USING btree ("cpin") WHERE "radcore"."gst_payments"."cancelled_at" is null;--> statement-breakpoint
ALTER TABLE "radcore"."gst_payments" ADD CONSTRAINT "ck_gst_payments_cancel_reason" CHECK (char_length("radcore"."gst_payments"."cancel_reason") <= 500);--> statement-breakpoint
ALTER TABLE "radcore"."gst_payments" ADD CONSTRAINT "ck_gst_payments_cancelled" CHECK (("radcore"."gst_payments"."cancelled_at" is null) = ("radcore"."gst_payments"."cancel_entry_id" is null) and ("radcore"."gst_payments"."cancelled_at" is null) = ("radcore"."gst_payments"."cancel_reason" is null));--> statement-breakpoint
-- A cancel sets its own three columns in the same save as its mirror entry (ADR-010 §13); nothing else changes.
GRANT UPDATE (cancelled_at, cancel_reason, cancel_entry_id) ON radcore.gst_payments TO radcore_app;--> statement-breakpoint
SELECT radcore.audit_attach('gst_payments', keep => array['number', 'business_date', 'cpin', 'cin', 'account_id', 'igst', 'cgst', 'sgst', 'cess',
  'amount', 'posted_entry_id', 'cancelled_at', 'cancel_reason', 'cancel_entry_id']);
