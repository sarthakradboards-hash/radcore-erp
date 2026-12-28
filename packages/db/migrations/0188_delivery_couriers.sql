CREATE TABLE "radcore"."delivery_couriers" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"delivery_id" uuid NOT NULL,
	"courier" text NOT NULL,
	"tracking_number" text,
	CONSTRAINT "ck_delivery_couriers_courier" CHECK (char_length("radcore"."delivery_couriers"."courier") <= 80),
	CONSTRAINT "ck_delivery_couriers_tracking_number" CHECK (char_length("radcore"."delivery_couriers"."tracking_number") <= 60)
);
--> statement-breakpoint
ALTER TABLE "radcore"."delivery_couriers" ADD CONSTRAINT "delivery_couriers_delivery_id_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "radcore"."deliveries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_delivery_couriers_delivery" ON "radcore"."delivery_couriers" USING btree ("delivery_id");--> statement-breakpoint
-- RAD-244 (ADR-005 §7b): courier details sit beside the delivery, with no posted-document guard. Every change is audited, as part of its delivery.
SELECT radcore.audit_attach('delivery_couriers', keep => array['delivery_id', 'courier', 'tracking_number'], owner => 'delivery_id', owner_table => 'deliveries');
