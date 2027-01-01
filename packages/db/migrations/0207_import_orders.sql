ALTER TABLE "radcore"."parties" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "radcore"."purchase_order_lines" ADD COLUMN "foreign_rate" numeric(18, 6);--> statement-breakpoint
ALTER TABLE "radcore"."purchase_orders" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "radcore"."purchase_orders" ADD COLUMN "fx_rate" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD CONSTRAINT "ck_parties_country" CHECK (char_length("radcore"."parties"."country") <= 56);--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD CONSTRAINT "ck_parties_abroad" CHECK (("radcore"."parties"."overseas" or ("radcore"."parties"."country" is null and "radcore"."parties"."currency" is null)) and "radcore"."parties"."currency" ~ '^[A-Z]{3}$');--> statement-breakpoint
ALTER TABLE "radcore"."purchase_order_lines" ADD CONSTRAINT "ck_purchase_order_lines_foreign_rate" CHECK ("radcore"."purchase_order_lines"."foreign_rate" >= 0 and "radcore"."purchase_order_lines"."foreign_rate" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."purchase_orders" ADD CONSTRAINT "ck_purchase_orders_fx_rate" CHECK ("radcore"."purchase_orders"."fx_rate" > 0 and "radcore"."purchase_orders"."fx_rate" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."purchase_orders" ADD CONSTRAINT "ck_purchase_orders_currency" CHECK (num_nulls("radcore"."purchase_orders"."currency", "radcore"."purchase_orders"."fx_rate") in (0, 2) and "radcore"."purchase_orders"."currency" ~ '^[A-Z]{3}$');