CREATE TABLE "radcore"."channel_order_events" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_order_id" uuid NOT NULL,
	"topic" text NOT NULL,
	"delivery_id" uuid NOT NULL,
	"source_updated_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	CONSTRAINT "ck_channel_order_events_topic" CHECK (char_length("radcore"."channel_order_events"."topic") <= 40),
	CONSTRAINT "ck_channel_order_events_outcome" CHECK ("radcore"."channel_order_events"."outcome" in ('applied', 'held', 'stale'))
);
--> statement-breakpoint
CREATE TABLE "radcore"."channel_orders" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"external_id" text NOT NULL,
	"label" text,
	"customer_name" text,
	"shop_total" numeric(18, 2),
	"status" text NOT NULL,
	"source_updated_at" timestamp with time zone NOT NULL,
	"order_id" uuid,
	"delivery_id" uuid,
	"hold_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decision_reason" text,
	CONSTRAINT "channel_orders_orderId_unique" UNIQUE("order_id"),
	CONSTRAINT "ck_channel_orders_external_id" CHECK (char_length("radcore"."channel_orders"."external_id") <= 40),
	CONSTRAINT "ck_channel_orders_label" CHECK (char_length("radcore"."channel_orders"."label") <= 40),
	CONSTRAINT "ck_channel_orders_customer_name" CHECK (char_length("radcore"."channel_orders"."customer_name") <= 200),
	CONSTRAINT "ck_channel_orders_shop_total" CHECK ("radcore"."channel_orders"."shop_total" >= 0 and "radcore"."channel_orders"."shop_total" <> 'NaN'),
	CONSTRAINT "ck_channel_orders_decision_reason" CHECK (char_length("radcore"."channel_orders"."decision_reason") <= 500),
	CONSTRAINT "ck_channel_orders_channel" CHECK ("radcore"."channel_orders"."channel" in ('shopify')),
	CONSTRAINT "ck_channel_orders_status" CHECK ("radcore"."channel_orders"."status" in ('taken', 'held', 'rejected', 'cancelled')),
	CONSTRAINT "ck_channel_orders_taken" CHECK ("radcore"."channel_orders"."status" <> 'taken' or "radcore"."channel_orders"."order_id" is not null),
	CONSTRAINT "ck_channel_orders_rejected" CHECK ("radcore"."channel_orders"."status" <> 'rejected' or "radcore"."channel_orders"."decision_reason" is not null)
);
--> statement-breakpoint
CREATE TABLE "radcore"."channel_items" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"external_id" text NOT NULL,
	"sku" text,
	"title" text NOT NULL,
	"item_id" uuid,
	CONSTRAINT "ck_channel_items_external_id" CHECK (char_length("radcore"."channel_items"."external_id") <= 40),
	CONSTRAINT "ck_channel_items_sku" CHECK (char_length("radcore"."channel_items"."sku") <= 64),
	CONSTRAINT "ck_channel_items_title" CHECK (char_length("radcore"."channel_items"."title") <= 200),
	CONSTRAINT "ck_channel_items_channel" CHECK ("radcore"."channel_items"."channel" in ('shopify'))
);
--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD COLUMN "ship_to_name" text;--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD COLUMN "ship_to_address" text;--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD COLUMN "ship_to_state_code" text;--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD COLUMN "paid_online" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "radcore"."channel_order_events" ADD CONSTRAINT "channel_order_events_channel_order_id_channel_orders_id_fk" FOREIGN KEY ("channel_order_id") REFERENCES "radcore"."channel_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."channel_orders" ADD CONSTRAINT "channel_orders_order_id_sales_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "radcore"."sales_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."channel_items" ADD CONSTRAINT "channel_items_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_channel_order_events_order" ON "radcore"."channel_order_events" USING btree ("channel_order_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_channel_orders_external" ON "radcore"."channel_orders" USING btree ("channel","external_id");--> statement-breakpoint
CREATE INDEX "ix_channel_orders_status" ON "radcore"."channel_orders" USING btree ("status","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_channel_items_external" ON "radcore"."channel_items" USING btree ("channel","external_id");--> statement-breakpoint
CREATE INDEX "ix_channel_items_item" ON "radcore"."channel_items" USING btree ("item_id");--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review') or "radcore"."role_templates"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD CONSTRAINT "ck_sales_orders_ship_to_name" CHECK (char_length("radcore"."sales_orders"."ship_to_name") <= 200);--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD CONSTRAINT "ck_sales_orders_ship_to_address" CHECK (char_length("radcore"."sales_orders"."ship_to_address") <= 400);--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD CONSTRAINT "ck_sales_orders_paid_online" CHECK ("radcore"."sales_orders"."paid_online" >= 0 and "radcore"."sales_orders"."paid_online" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD CONSTRAINT "ck_sales_orders_ship_to" CHECK ("radcore"."sales_orders"."ship_to_state_code" ~ '^[0-9]{2}$' or ("radcore"."sales_orders"."ship_to_state_code" is null and "radcore"."sales_orders"."ship_to_name" is null and "radcore"."sales_orders"."ship_to_address" is null));
--> statement-breakpoint
--> statement-breakpoint
-- RAD-197 (M7-02; ADR-013 §3, §5). Audited like every table (ADR-005 §5, §7c). An order's ship-to address and a customer's
-- name are personal data: the trail keeps references, not copies.
SELECT radcore.audit_attach('sales_orders', keep => array['number', 'party_id', 'price_list_id', 'quote_id', 'business_date', 'status',
  'notes', 'close_reason', 'ship_to_name', 'ship_to_state_code', 'paid_online', 'override_version', 'override_after', 'place_of_supply', 'taxable', 'cgst', 'sgst',
  'igst', 'round_off', 'total'], redact => array['ship_to_address']);
--> statement-breakpoint
SELECT radcore.audit_attach('channel_orders', keep => array['channel', 'external_id', 'label', 'shop_total', 'status', 'source_updated_at',
  'order_id', 'delivery_id', 'hold_reasons', 'decision_reason'], redact => array['customer_name']);
--> statement-breakpoint
SELECT radcore.audit_attach('channel_order_events', keep => array['channel_order_id', 'topic', 'delivery_id', 'source_updated_at', 'outcome'],
  owner => 'channel_order_id', owner_table => 'channel_orders');
--> statement-breakpoint
SELECT radcore.audit_attach('channel_items', keep => array['channel', 'external_id', 'sku', 'title', 'item_id']);
--> statement-breakpoint
-- A taken order keeps its row: only lib-sales moves it on.
REVOKE TRUNCATE ON radcore.channel_orders, radcore.channel_order_events, radcore.channel_items FROM radcore_app;
--> statement-breakpoint
-- The keys (ADR-013 §11): all-only, no second factor, since none moves money by itself. A released order still passes the
-- order's own checks. Each joins the role's template too, so a reset keeps it (RAD-83).
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT r, 'integrations:manage', 'all' FROM unnest(array['admin', 'owner']) AS r
UNION ALL SELECT r, 'online_orders:review', 'all' FROM unnest(array['admin', 'owner', 'sales', 'stores']) AS r
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT r, 'integrations:manage', 'all' FROM unnest(array['admin', 'owner']) AS r
UNION ALL SELECT r, 'online_orders:review', 'all' FROM unnest(array['admin', 'owner', 'sales', 'stores']) AS r
ON CONFLICT DO NOTHING;
