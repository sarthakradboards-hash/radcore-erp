CREATE TABLE "radcore"."channel_payouts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"external_id" text NOT NULL,
	"paid_on" date NOT NULL,
	"net" numeric(18, 2) NOT NULL,
	"fee" numeric(18, 2) NOT NULL,
	"status" text NOT NULL,
	"entry_id" uuid,
	"hold_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decision_reason" text,
	CONSTRAINT "channel_payouts_entryId_unique" UNIQUE("entry_id"),
	CONSTRAINT "ck_channel_payouts_external_id" CHECK (char_length("radcore"."channel_payouts"."external_id") <= 40),
	CONSTRAINT "ck_channel_payouts_net" CHECK ("radcore"."channel_payouts"."net" >= 0 and "radcore"."channel_payouts"."net" <> 'NaN'),
	CONSTRAINT "ck_channel_payouts_fee" CHECK ("radcore"."channel_payouts"."fee" >= 0 and "radcore"."channel_payouts"."fee" <> 'NaN'),
	CONSTRAINT "ck_channel_payouts_decision_reason" CHECK (char_length("radcore"."channel_payouts"."decision_reason") <= 500),
	CONSTRAINT "ck_channel_payouts_channel" CHECK ("radcore"."channel_payouts"."channel" in ('shopify')),
	CONSTRAINT "ck_channel_payouts_status" CHECK ("radcore"."channel_payouts"."status" in ('booked', 'held', 'closed')),
	CONSTRAINT "ck_channel_payouts_booked" CHECK (("radcore"."channel_payouts"."status" = 'booked') = ("radcore"."channel_payouts"."entry_id" is not null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_channel_payouts_external" ON "radcore"."channel_payouts" USING btree ("channel","external_id");
--> statement-breakpoint
INSERT INTO radcore.accounts (system_key, name, type, control_kind) VALUES ('shopify_fees', 'Online Store Fees', 'expense', 'none');--> statement-breakpoint
SELECT radcore.audit_attach('channel_payouts', keep => array['channel', 'external_id', 'paid_on', 'net', 'fee', 'status', 'entry_id', 'hold_reasons', 'decision_reason']);--> statement-breakpoint
REVOKE TRUNCATE ON radcore.channel_payouts FROM radcore_app;
