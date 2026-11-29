DROP VIEW "radcore"."gst_unpaid_credit";--> statement-breakpoint
CREATE VIEW "radcore"."gst_unpaid_credit" AS (with claimed as (select document_table, document_id, sum(coalesce(credit_cgst, 0) + coalesce(credit_sgst, 0) + coalesce(credit_igst, 0)) as credit
    from radcore.gst_inward_lines where sign = 1 and document_table in ('purchase_bills', 'expenses') group by document_table, document_id),
  docs as (select 'purchase_bills' as document_table, id, number, business_date, supplier_invoice_date, party_id, total from radcore.purchase_bills where status = 'posted'
    union all
    select 'expenses', id, number, business_date, supplier_invoice_date, party_id, total from radcore.expenses where status = 'posted' and party_id is not null)
  select d.document_table, d.id as document_id, d.number, d.business_date, d.supplier_invoice_date as invoice_date, d.party_id, pa.name as party_name, d.total, coalesce(p.paid, 0) as paid,
    c.credit
  from docs d join claimed c on c.document_table = d.document_table and c.document_id = d.id and c.credit > 0
    join radcore.parties pa on pa.id = d.party_id
    left join radcore.v_document_paid p on p.document_table = d.document_table and p.document_id = d.id
  where d.total - coalesce(p.paid, 0) > 0);--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.gst_unpaid_credit FROM radcore_app;
