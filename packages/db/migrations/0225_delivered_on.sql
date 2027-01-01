ALTER TABLE "radcore"."delivery_couriers" ADD COLUMN "delivered_on" date;
--> statement-breakpoint
-- D-058 (RAD-278): the delivered date is audited with the courier it sits beside.
SELECT radcore.audit_attach('delivery_couriers', keep => array['delivery_id', 'courier', 'tracking_number', 'delivered_on'], owner => 'delivery_id', owner_table => 'deliveries');
