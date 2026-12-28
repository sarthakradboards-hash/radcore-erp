ALTER TABLE "radcore"."reconciliation_days" ADD COLUMN "compared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "radcore"."reconciliation_days" ADD COLUMN "reconciled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "radcore"."reconciliation_days" ADD COLUMN "reconciled_by" text;--> statement-breakpoint
ALTER TABLE "radcore"."reconciliation_days" ADD COLUMN "signed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "radcore"."reconciliation_days" ADD COLUMN "signed_by" text;--> statement-breakpoint
-- A day compared before this column: its last change was its compare.
UPDATE "radcore"."reconciliation_days" SET "compared_at" = "updated_at" WHERE "status" = 'compared';--> statement-breakpoint
ALTER TABLE "radcore"."reconciliation_days" ADD CONSTRAINT "ck_reconciliation_days_compared" CHECK ("radcore"."reconciliation_days"."status" <> 'compared' or "radcore"."reconciliation_days"."compared_at" is not null);--> statement-breakpoint
ALTER TABLE "radcore"."reconciliation_days" ADD CONSTRAINT "ck_reconciliation_days_reconciled" CHECK (num_nulls("radcore"."reconciliation_days"."reconciled_at", "radcore"."reconciliation_days"."reconciled_by") in (0, 2)
    and ("radcore"."reconciliation_days"."reconciled_at" is null or "radcore"."reconciliation_days"."status" = 'compared'));--> statement-breakpoint
ALTER TABLE "radcore"."reconciliation_days" ADD CONSTRAINT "ck_reconciliation_days_signed" CHECK (num_nulls("radcore"."reconciliation_days"."signed_at", "radcore"."reconciliation_days"."signed_by") in (0, 2)
    and ("radcore"."reconciliation_days"."signed_at" is null or "radcore"."reconciliation_days"."reconciled_at" is not null));--> statement-breakpoint
-- The audit trigger again, for the new columns: who marked and signed, and when, are kept past retention.
SELECT radcore.audit_attach('reconciliation_days', keep => array['business_date', 'status', 'run_id', 'compared_at', 'reconciled_at',
  'reconciled_by', 'signed_at', 'signed_by'], redact => array['problems']);
