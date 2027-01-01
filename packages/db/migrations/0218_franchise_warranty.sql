DROP VIEW "radcore"."v_unit_sales";--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD COLUMN "to_franchise" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE VIEW "radcore"."v_unit_sales" AS (select u.id as unit_id, u.item_id, u.serial_key, i.party_id, min(i.business_date) as invoiced_on,
  bool_or(i.to_franchise) as franchise,
  case when bool_or(i.to_franchise) then min(r.bought_on) else min(i.business_date) end as sold_on
  from radcore.units u
  join radcore.invoice_lines l on l.delivery_line_id = u.sale_line_id
  join radcore.invoices i on i.id = l.invoice_id and i.status = 'posted'
  left join radcore.unit_riders r on r.unit_id = u.id and r.sale_line_id = u.sale_line_id
  group by u.id, u.item_id, u.serial_key, i.party_id);
--> statement-breakpoint
-- RAD-24's rule for a view's migration: no writing through a view, since a simple view writes as its owner.
REVOKE INSERT, UPDATE, DELETE ON "radcore"."v_unit_sales" FROM radcore_app;
--> statement-breakpoint
-- D-054 (RAD-278): the invoice's franchise mark is frozen at posting, and audited. No franchise sale is posted yet, so nothing
-- is backfilled.
SELECT radcore.audit_attach('invoices',
  keep => array['status', 'number', 'party_id', 'owner', 'price_list_id', 'business_date', 'due_date', 'notes', 'ship_to_name', 'ship_to_state_code', 'issuer_legal_name',
    'issuer_gstin', 'issuer_address_line1', 'issuer_address_line2', 'issuer_city', 'issuer_pincode', 'issuer_state_code', 'buyer_name',
    'buyer_gstin', 'buyer_state_code', 'place_of_supply', 'ecommerce_gstin', 'to_franchise', 'taxable', 'cgst', 'sgst', 'igst', 'cess', 'round_off', 'total',
    'override_version', 'override_after', 'posted_entry_id', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'cancel_entry_id',
    'irn', 'irn_ack_number', 'irn_ack_date', 'irn_qr', 'irn_cancelled_at'],
  redact => array['ship_to_address', 'buyer_address_line1', 'buyer_address_line2', 'buyer_city', 'buyer_pincode']);
