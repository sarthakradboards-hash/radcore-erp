CREATE TABLE "radcore"."channel_order_refunds" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"order_external_id" text NOT NULL,
	"external_id" text NOT NULL,
	"amount" numeric(18, 2),
	"status" text NOT NULL,
	"credit_note_id" uuid,
	"hold_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decision_reason" text,
	CONSTRAINT "channel_order_refunds_creditNoteId_unique" UNIQUE("credit_note_id"),
	CONSTRAINT "ck_channel_order_refunds_order_external_id" CHECK (char_length("radcore"."channel_order_refunds"."order_external_id") <= 40),
	CONSTRAINT "ck_channel_order_refunds_external_id" CHECK (char_length("radcore"."channel_order_refunds"."external_id") <= 40),
	CONSTRAINT "ck_channel_order_refunds_amount" CHECK ("radcore"."channel_order_refunds"."amount" >= 0 and "radcore"."channel_order_refunds"."amount" <> 'NaN'),
	CONSTRAINT "ck_channel_order_refunds_decision_reason" CHECK (char_length("radcore"."channel_order_refunds"."decision_reason") <= 500),
	CONSTRAINT "ck_channel_order_refunds_channel" CHECK ("radcore"."channel_order_refunds"."channel" in ('shopify')),
	CONSTRAINT "ck_channel_order_refunds_status" CHECK ("radcore"."channel_order_refunds"."status" in ('drafted', 'held', 'closed')),
	CONSTRAINT "ck_channel_order_refunds_drafted" CHECK ("radcore"."channel_order_refunds"."status" <> 'drafted' or "radcore"."channel_order_refunds"."credit_note_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "radcore"."channel_order_refunds" ADD CONSTRAINT "channel_order_refunds_credit_note_id_credit_notes_id_fk" FOREIGN KEY ("credit_note_id") REFERENCES "radcore"."credit_notes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_channel_order_refunds_external" ON "radcore"."channel_order_refunds" USING btree ("channel","external_id");--> statement-breakpoint
CREATE INDEX "ix_channel_order_refunds_order" ON "radcore"."channel_order_refunds" USING btree ("channel","order_external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_channel_order_refunds_external" ON "radcore"."channel_order_refunds" USING btree ("channel","external_id");--> statement-breakpoint
CREATE INDEX "ix_channel_order_refunds_order" ON "radcore"."channel_order_refunds" USING btree ("channel","order_external_id");--> statement-breakpoint
