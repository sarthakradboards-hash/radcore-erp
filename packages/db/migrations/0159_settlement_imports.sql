CREATE TABLE "radcore"."settlement_imports" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"file_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"booked" integer,
	"held" integer,
	"present" integer,
	"refusals" jsonb,
	CONSTRAINT "ck_settlement_imports_source" CHECK ("radcore"."settlement_imports"."source" in ('shopify', 'card')),
	CONSTRAINT "ck_settlement_imports_status" CHECK ("radcore"."settlement_imports"."status" in ('queued', 'imported', 'refused')),
	CONSTRAINT "ck_settlement_imports_counts" CHECK (("radcore"."settlement_imports"."status" = 'imported') = ("radcore"."settlement_imports"."booked" is not null and "radcore"."settlement_imports"."held" is not null and "radcore"."settlement_imports"."present" is not null))
);
--> statement-breakpoint
ALTER TABLE "radcore"."channel_payouts" DROP CONSTRAINT "ck_channel_payouts_channel";--> statement-breakpoint
ALTER TABLE "radcore"."settlement_imports" ADD CONSTRAINT "settlement_imports_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "radcore"."files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_settlement_imports_file" ON "radcore"."settlement_imports" USING btree ("file_id");--> statement-breakpoint
ALTER TABLE "radcore"."channel_payouts" ADD CONSTRAINT "ck_channel_payouts_channel" CHECK ("radcore"."channel_payouts"."channel" in ('shopify', 'card'));
--> statement-breakpoint
INSERT INTO radcore.accounts (system_key, name, type, control_kind) VALUES ('card_fees', 'Card Machine Fees', 'expense', 'none');--> statement-breakpoint
SELECT radcore.audit_attach('settlement_imports', keep => array['source', 'file_id', 'status', 'booked', 'held', 'present'],
  redact => array['refusals']);--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.settlement_imports FROM radcore_app;
