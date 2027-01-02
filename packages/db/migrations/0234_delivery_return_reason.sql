ALTER TABLE "radcore"."delivery_returns" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "radcore"."delivery_returns" ADD CONSTRAINT "ck_delivery_returns_reason" CHECK (char_length("radcore"."delivery_returns"."reason") <= 500);
--> statement-breakpoint
SELECT radcore.audit_attach('delivery_returns', keep => array['status', 'number', 'delivery_id', 'party_id', 'owner', 'location_id',
  'business_date', 'notes', 'reason', 'posted_entry_id', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'cancel_entry_id']);
