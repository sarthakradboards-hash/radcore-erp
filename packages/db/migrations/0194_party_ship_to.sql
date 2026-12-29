ALTER TABLE "radcore"."parties" ADD COLUMN "ship_address_line1" text;--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD COLUMN "ship_address_line2" text;--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD COLUMN "ship_city" text;--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD COLUMN "ship_pincode" text;--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD COLUMN "ship_state_code" text;--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD CONSTRAINT "ck_parties_ship_address_line1" CHECK (char_length("radcore"."parties"."ship_address_line1") <= 200);--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD CONSTRAINT "ck_parties_ship_address_line2" CHECK (char_length("radcore"."parties"."ship_address_line2") <= 200);--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD CONSTRAINT "ck_parties_ship_city" CHECK (char_length("radcore"."parties"."ship_city") <= 100);--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD CONSTRAINT "ck_parties_ship_pincode" CHECK ("radcore"."parties"."ship_pincode" ~ '^[1-9][0-9]{5}$');--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD CONSTRAINT "ck_parties_ship_state" CHECK ("radcore"."parties"."ship_state_code" ~ '^[0-9]{2}$' and "radcore"."parties"."ship_state_code" <> '96');--> statement-breakpoint
ALTER TABLE "radcore"."parties" ADD CONSTRAINT "ck_parties_ship" CHECK (num_nulls("radcore"."parties"."ship_address_line1", "radcore"."parties"."ship_city", "radcore"."parties"."ship_pincode", "radcore"."parties"."ship_state_code") in (0, 4)
    and ("radcore"."parties"."ship_address_line2" is null or "radcore"."parties"."ship_address_line1" is not null));
--> statement-breakpoint
-- A table that gains a column is attached again (ADR-005 §5): the shipping address is redacted like the billing one, its state kept.
SELECT radcore.audit_attach('parties',
  keep => array['name', 'customer', 'dealer', 'franchisee', 'supplier', 'gstin', 'pan', 'composition', 'overseas', 'state_code', 'ship_state_code',
    'credit_days', 'credit_limit', 'active', 'system_key'],
  redact => array['phone', 'email', 'address_line1', 'address_line2', 'city', 'pincode', 'ship_address_line1', 'ship_address_line2', 'ship_city',
    'ship_pincode']);
