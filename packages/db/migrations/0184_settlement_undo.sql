ALTER TABLE "radcore"."channel_payouts" DROP CONSTRAINT "ck_channel_payouts_status";--> statement-breakpoint
ALTER TABLE "radcore"."channel_payouts" DROP CONSTRAINT "ck_channel_payouts_booked";--> statement-breakpoint
ALTER TABLE "radcore"."settlement_imports" DROP CONSTRAINT "ck_settlement_imports_status";--> statement-breakpoint
ALTER TABLE "radcore"."settlement_imports" DROP CONSTRAINT "ck_settlement_imports_counts";--> statement-breakpoint
DROP INDEX "radcore"."ux_channel_payouts_external";--> statement-breakpoint
ALTER TABLE "radcore"."channel_payouts" ADD COLUMN "import_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."settlement_imports" ADD COLUMN "undo_reason" text;--> statement-breakpoint
ALTER TABLE "radcore"."settlement_imports" ADD COLUMN "filename" text;--> statement-breakpoint
ALTER TABLE "radcore"."channel_payouts" ADD CONSTRAINT "channel_payouts_import_id_settlement_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "radcore"."settlement_imports"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_channel_payouts_import" ON "radcore"."channel_payouts" USING btree ("import_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_channel_payouts_external" ON "radcore"."channel_payouts" USING btree ("channel","external_id") WHERE "radcore"."channel_payouts"."status" <> 'undone';--> statement-breakpoint
ALTER TABLE "radcore"."channel_payouts" ADD CONSTRAINT "ck_channel_payouts_status" CHECK ("radcore"."channel_payouts"."status" in ('booked', 'held', 'closed', 'undone'));--> statement-breakpoint
ALTER TABLE "radcore"."channel_payouts" ADD CONSTRAINT "ck_channel_payouts_booked" CHECK ("radcore"."channel_payouts"."status" = 'undone' or ("radcore"."channel_payouts"."status" = 'booked') = ("radcore"."channel_payouts"."entry_id" is not null));--> statement-breakpoint
ALTER TABLE "radcore"."settlement_imports" ADD CONSTRAINT "ck_settlement_imports_undo_reason" CHECK (char_length("radcore"."settlement_imports"."undo_reason") <= 500);--> statement-breakpoint
ALTER TABLE "radcore"."settlement_imports" ADD CONSTRAINT "ck_settlement_imports_filename" CHECK (char_length("radcore"."settlement_imports"."filename") <= 255);--> statement-breakpoint
ALTER TABLE "radcore"."settlement_imports" ADD CONSTRAINT "ck_settlement_imports_status" CHECK ("radcore"."settlement_imports"."status" in ('queued', 'imported', 'refused', 'undone'));--> statement-breakpoint
ALTER TABLE "radcore"."settlement_imports" ADD CONSTRAINT "ck_settlement_imports_counts" CHECK (("radcore"."settlement_imports"."status" in ('imported', 'undone')) = ("radcore"."settlement_imports"."booked" is not null and "radcore"."settlement_imports"."held" is not null and "radcore"."settlement_imports"."present" is not null));--> statement-breakpoint
SELECT radcore.audit_attach('channel_payouts', keep => array['channel', 'external_id', 'paid_on', 'net', 'fee', 'status', 'entry_id', 'hold_reasons', 'decision_reason', 'import_id']);--> statement-breakpoint
SELECT radcore.audit_attach('settlement_imports', keep => array['source','file_id','status','booked','held','present','undo_reason','filename'], redact => array['refusals']);
