CREATE TABLE "radcore"."channel_order_payments" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"order_external_id" text NOT NULL,
	"external_id" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"paid_on" date NOT NULL,
	"receipt_id" uuid,
	"applied_amount" numeric(18, 2) DEFAULT '0' NOT NULL,
	CONSTRAINT "channel_order_payments_receiptId_unique" UNIQUE("receipt_id"),
	CONSTRAINT "ck_channel_order_payments_order_external_id" CHECK (char_length("radcore"."channel_order_payments"."order_external_id") <= 40),
	CONSTRAINT "ck_channel_order_payments_external_id" CHECK (char_length("radcore"."channel_order_payments"."external_id") <= 40),
	CONSTRAINT "ck_channel_order_payments_amount" CHECK ("radcore"."channel_order_payments"."amount" >= 0 and "radcore"."channel_order_payments"."amount" <> 'NaN'),
	CONSTRAINT "ck_channel_order_payments_applied_amount" CHECK ("radcore"."channel_order_payments"."applied_amount" >= 0 and "radcore"."channel_order_payments"."applied_amount" <> 'NaN'),
	CONSTRAINT "ck_channel_order_payments_channel" CHECK ("radcore"."channel_order_payments"."channel" in ('shopify')),
	CONSTRAINT "ck_channel_order_payments_applied" CHECK ("radcore"."channel_order_payments"."applied_amount" >= 0 and "radcore"."channel_order_payments"."applied_amount" <= "radcore"."channel_order_payments"."amount")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_channel_order_payments_external" ON "radcore"."channel_order_payments" USING btree ("channel","external_id");--> statement-breakpoint
CREATE INDEX "ix_channel_order_payments_order" ON "radcore"."channel_order_payments" USING btree ("channel","order_external_id");
--> statement-breakpoint
INSERT INTO radcore.accounts (system_key, name, type, control_kind, parent_id)
SELECT 'shopify_settlements', 'Shopify settlements', 'asset', 'none', id FROM radcore.accounts WHERE system_key = 'bank';--> statement-breakpoint
SELECT radcore.audit_attach('channel_order_payments', keep => array['channel', 'order_external_id', 'external_id', 'amount', 'paid_on', 'receipt_id', 'applied_amount']);--> statement-breakpoint
REVOKE TRUNCATE ON radcore.channel_order_payments FROM radcore_app;
