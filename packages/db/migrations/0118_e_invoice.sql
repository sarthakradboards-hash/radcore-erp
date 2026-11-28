ALTER TABLE "radcore"."invoices" ADD COLUMN "irn" text;--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD COLUMN "irn_ack_number" text;--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD COLUMN "irn_ack_date" date;--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD COLUMN "irn_qr" text;--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD COLUMN "irn_cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD CONSTRAINT "ck_invoices_irn_ack_number" CHECK (char_length("radcore"."invoices"."irn_ack_number") <= 20);--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD CONSTRAINT "ck_invoices_irn_qr" CHECK (char_length("radcore"."invoices"."irn_qr") <= 4000);--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD CONSTRAINT "ck_invoices_irn" CHECK (("radcore"."invoices"."irn" is null or "radcore"."invoices"."irn" ~ '^[0-9a-f]{64}$' and "radcore"."invoices"."status" <> 'draft') and ("radcore"."invoices"."irn" is null) = ("radcore"."invoices"."irn_ack_number" is null)
    and ("radcore"."invoices"."irn" is null) = ("radcore"."invoices"."irn_ack_date" is null) and ("radcore"."invoices"."irn" is null) = ("radcore"."invoices"."irn_qr" is null) and ("radcore"."invoices"."irn_cancelled_at" is null or "radcore"."invoices"."irn" is not null));--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD CONSTRAINT "ck_invoices_irn_live" CHECK ("radcore"."invoices"."status" <> 'cancelled' or "radcore"."invoices"."irn" is null or "radcore"."invoices"."irn_cancelled_at" is not null);--> statement-breakpoint
-- RAD-161 (ADR-010 §12, RC-116, D-03): the e-invoice fields are ADR-007 §2's write-once columns on a posted invoice,
-- so the guard's third argument names them; the rest of a posted invoice stays as it was.
DROP TRIGGER guard_posted_document ON radcore.invoices;
--> statement-breakpoint
CREATE TRIGGER guard_posted_document BEFORE INSERT OR UPDATE OR DELETE ON radcore.invoices
  FOR EACH ROW EXECUTE FUNCTION radcore.guard_posted_document('draft', 'cancelled_at,cancelled_by,cancel_reason,cancel_entry_id',
    'irn,irn_ack_number,irn_ack_date,irn_qr,irn_cancelled_at');
--> statement-breakpoint
-- Audited with the rest of each row (ADR-005 §5): none of them is personal data.
SELECT radcore.audit_attach('invoices',
  keep => array['status', 'number', 'party_id', 'owner', 'price_list_id', 'business_date', 'notes', 'ship_to_name', 'ship_to_state_code', 'issuer_legal_name',
    'issuer_gstin', 'issuer_address_line1', 'issuer_address_line2', 'issuer_city', 'issuer_pincode', 'issuer_state_code', 'buyer_name',
    'buyer_gstin', 'buyer_state_code', 'place_of_supply', 'ecommerce_gstin', 'taxable', 'cgst', 'sgst', 'igst', 'cess', 'round_off', 'total',
    'override_version', 'override_after', 'posted_entry_id', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'cancel_entry_id',
    'irn', 'irn_ack_number', 'irn_ack_date', 'irn_qr', 'irn_cancelled_at'],
  redact => array['ship_to_address', 'buyer_address_line1', 'buyer_address_line2', 'buyer_city', 'buyer_pincode']);
