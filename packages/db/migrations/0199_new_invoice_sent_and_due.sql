DROP VIEW "radcore"."v_open_bills";--> statement-breakpoint
DROP VIEW "radcore"."v_sales_document_refs";--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "radcore"."sales_orders" ADD COLUMN "handed_over" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."quick_bill_holds" ADD COLUMN "courier" json;--> statement-breakpoint
ALTER TABLE "radcore"."quick_bill_holds" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'attendance:read', 'attendance:write', 'leave:approve', 'invoices:extend_due') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'attendance:read', 'attendance:write', 'leave:approve', 'invoices:extend_due') or "radcore"."role_templates"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."invoices" ADD CONSTRAINT "ck_invoices_due_date" CHECK ("radcore"."invoices"."due_date" is null or "radcore"."invoices"."due_date" between "radcore"."invoices"."business_date" and "radcore"."invoices"."business_date" + 365);--> statement-breakpoint
CREATE VIEW "radcore"."v_sales_document_refs" AS (select 'invoices'::text as document_table, i.id as document_id, i.number, i.business_date, i.due_date
  from radcore.invoices i where i.status <> 'draft'
  union all
  select 'credit_notes'::text, c.id, c.number, c.business_date, null::date from radcore.credit_notes c where c.status <> 'draft'
  union all
  select o.document_table, o.document_id, o.number, o.document_date, o.due_date from radcore.v_opening_documents o);
--> statement-breakpoint
CREATE VIEW "radcore"."v_open_bills" AS (select b.party_id, b.side, b.document_table, b.document_id, coalesce(o.document_date, b.bill_date) as bill_date,
    coalesce(r.due_date, b.bill_date + coalesce(p.credit_days, (select (s.value #>> '{}')::int from radcore.settings s
      where s.key = 'accounts.default_credit_days'), 0)) as due_date,
    b.amount, coalesce(d.paid, 0) as paid, b.amount - coalesce(d.paid, 0) as open
  from (select l.party_id, ad.side, e.source_table as document_table, e.source_id as document_id, min(l.business_date) as bill_date,
      sum(case ad.side when 'receivable' then l.debit else l.credit end) as amount
    from radcore.journal_lines l
    join radcore.journal_entries e on e.id = l.entry_id
    join radcore.accounts a on a.id = l.account_id
    join radcore.allocatable_documents ad on ad.document_table = e.source_table and ad.kind = 'charge'
      and a.system_key = case ad.side when 'receivable' then 'debtors' else 'creditors' end
    where l.party_id is not null and e.reverses_entry_id is null
      and not exists (select 1 from radcore.journal_entries r where r.reverses_entry_id = e.id)
    group by l.party_id, ad.side, e.source_table, e.source_id) b
  join radcore.parties p on p.id = b.party_id
  -- An opening invoice or bill is aged by Vyapar's own dates, not its opening entry's (RAD-166).
  left join radcore.v_opening_documents o on o.document_table = b.document_table and o.document_id = b.document_id
  left join radcore.v_sales_document_refs r on r.document_table = b.document_table and r.document_id = b.document_id
  left join radcore.v_document_paid d on d.document_table = b.document_table and d.document_id = b.document_id
  where b.amount - coalesce(d.paid, 0) > 0);--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.v_open_bills, radcore.v_sales_document_refs FROM radcore_app;
--> statement-breakpoint
-- Quick bills' and jobs' orders made before this column: held ones, and those whose invoice has a ship-to while the order has none
-- (only the quick bill and a job's bill put one there, under whatever name the company had then).
UPDATE radcore.sales_orders o SET handed_over = true WHERE o.ship_to_state_code IS NULL AND (o.source = 'job'
  OR EXISTS (SELECT 1 FROM radcore.quick_bill_holds h WHERE h.order_id = o.id) OR EXISTS (
  SELECT 1 FROM radcore.deliveries d JOIN radcore.delivery_lines dl ON dl.delivery_id = d.id
    JOIN radcore.invoice_lines il ON il.delivery_line_id = dl.id JOIN radcore.invoices i ON i.id = il.invoice_id
   WHERE d.order_id = o.id AND i.ship_to_state_code IS NOT NULL));
--> statement-breakpoint
-- A draft billing handed-over goods again, made before this, holds no ship-to: it takes the shop's, or it would post on the
-- customer's state.
UPDATE radcore.invoices i SET ship_to_name = c.legal_name, ship_to_state_code = c.state_code,
  ship_to_address = concat_ws(', ', nullif(c.address_line1, ''), nullif(c.address_line2, ''), nullif(c.city, ''), nullif(c.pincode, ''))
  FROM radcore.company c
 WHERE i.status = 'draft' AND i.ship_to_state_code IS NULL
   AND (SELECT bool_and(so.handed_over) FROM radcore.invoice_lines l JOIN radcore.delivery_lines dl ON dl.id = l.delivery_line_id
          JOIN radcore.deliveries d ON d.id = dl.delivery_id JOIN radcore.sales_orders so ON so.id = d.order_id
         WHERE l.invoice_id = i.id);
--> statement-breakpoint
-- A table that gains a column is attached again (ADR-005 §5).
SELECT radcore.audit_attach('sales_orders', keep => array['number', 'party_id', 'price_list_id', 'quote_id', 'business_date', 'status',
  'notes', 'close_reason', 'ship_to_name', 'ship_to_state_code', 'paid_online', 'source', 'handed_over', 'override_version', 'override_after', 'place_of_supply', 'taxable', 'cgst', 'sgst',
  'igst', 'round_off', 'total'], redact => array['ship_to_address']);
--> statement-breakpoint
SELECT radcore.audit_attach('invoices',
  keep => array['status', 'number', 'party_id', 'owner', 'price_list_id', 'business_date', 'due_date', 'notes', 'ship_to_name', 'ship_to_state_code', 'issuer_legal_name',
    'issuer_gstin', 'issuer_address_line1', 'issuer_address_line2', 'issuer_city', 'issuer_pincode', 'issuer_state_code', 'buyer_name',
    'buyer_gstin', 'buyer_state_code', 'place_of_supply', 'ecommerce_gstin', 'taxable', 'cgst', 'sgst', 'igst', 'cess', 'round_off', 'total',
    'override_version', 'override_after', 'posted_entry_id', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'cancel_entry_id',
    'irn', 'irn_ack_number', 'irn_ack_date', 'irn_qr', 'irn_cancelled_at'],
  redact => array['ship_to_address', 'buyer_address_line1', 'buyer_address_line2', 'buyer_city', 'buyer_pincode']);
--> statement-breakpoint
SELECT radcore.audit_attach('quick_bill_holds', keep => array['order_id', 'location_id', 'payments', 'picks', 'courier', 'due_date']);
--> statement-breakpoint
-- invoices:extend_due (RAD-255, ADR-007 §9): admin and owner to begin with; an admin ticks it for any other role.
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT r, 'invoices:extend_due', 'all' FROM unnest(array['admin', 'owner']) AS r
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT r, 'invoices:extend_due', 'all' FROM unnest(array['admin', 'owner']) AS r
ON CONFLICT DO NOTHING;
