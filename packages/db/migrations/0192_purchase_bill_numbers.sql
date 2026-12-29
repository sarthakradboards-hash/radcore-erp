CREATE VIEW "radcore"."v_purchase_bill_numbers" AS (select party_id, supplier_invoice_fy, supplier_invoice_key from radcore.purchase_bills where cancel_entry_id is null);--> statement-breakpoint
-- RAD-24's rule for a view's migration: no writing through a view.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.v_purchase_bill_numbers FROM radcore_app;
