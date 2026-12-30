DROP VIEW "radcore"."gst_unpaid_credit";--> statement-breakpoint
DROP VIEW "radcore"."gst_inward_lines";--> statement-breakpoint
ALTER TABLE "radcore"."purchase_bills" ADD COLUMN "overseas" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."expenses" ADD COLUMN "overseas" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Attached first, with overseas in their lists, so the fills below are recorded.
SELECT radcore.audit_attach('purchase_bills', keep => array['number', 'party_id', 'business_date', 'status', 'supplier_invoice_number',
  'supplier_invoice_key', 'supplier_invoice_date', 'supplier_invoice_fy', 'supplier_gstin', 'stated_total', 'file_id', 'notes', 'place_of_supply', 'taxable', 'cgst', 'sgst', 'igst',
  'round_off', 'total', 'tds', 'owed', 'posted_entry_id', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'cancel_entry_id', 'overseas']);--> statement-breakpoint
SELECT radcore.audit_attach('expenses', keep => array['number', 'business_date', 'party_id', 'supplier_invoice_number', 'supplier_invoice_date',
  'supplier_gstin', 'pay_from_account_id', 'status', 'stated_total', 'total', 'tds', 'file_id', 'notes', 'posted_entry_id', 'cancelled_at',
  'cancelled_by', 'cancel_reason', 'cancel_entry_id', 'overseas']);--> statement-breakpoint
-- RAD-268 (the architect on the ticket): 3B reads a purchase only from what its document stored at posting. Composition and
-- unregistered are already there (credit_reason, supplier_gstin); overseas is filled once from the party as it is today. Posted
-- documents are fixed, so only that guard is lifted while they're filled; the audit trigger records the change.
-- shortcut: an overseas supplier already edited into an Indian one fills as not overseas; only made-up data exists today.
SELECT set_config('app.principal', 'system:migrate', true);--> statement-breakpoint
ALTER TABLE radcore.purchase_bills DISABLE TRIGGER guard_posted_document;--> statement-breakpoint
UPDATE radcore.purchase_bills d SET overseas = true FROM radcore.parties p WHERE p.id = d.party_id AND p.overseas AND d.status <> 'draft';--> statement-breakpoint
ALTER TABLE radcore.purchase_bills ENABLE TRIGGER guard_posted_document;--> statement-breakpoint
ALTER TABLE radcore.expenses DISABLE TRIGGER guard_posted_document;--> statement-breakpoint
UPDATE radcore.expenses d SET overseas = true FROM radcore.parties p WHERE p.id = d.party_id AND p.overseas AND d.status <> 'draft';--> statement-breakpoint
ALTER TABLE radcore.expenses ENABLE TRIGGER guard_posted_document;--> statement-breakpoint
CREATE VIEW "radcore"."gst_inward_lines" AS (with ours as (select state_code from radcore.company limit 1),
  base as (
    select 'purchase_bills' as document_table, b.id as document_id, l.id as line_id, b.status, b.business_date,
      ce.business_date as cancel_date, b.supplier_invoice_date, b.supplier_gstin is not null as registered, b.overseas,
      coalesce(left(b.supplier_gstin, 2) = (select state_code from ours), false) as intra_state, l.gst_rate, l.taxable, l.cgst, l.sgst, l.igst, l.rcm_cgst, l.rcm_sgst, l.rcm_igst,
      l.credit_cgst, l.credit_sgst, l.credit_igst, l.credit_reason
    from radcore.purchase_bills b join radcore.purchase_bill_lines l on l.bill_id = b.id
      left join radcore.journal_entries ce on ce.id = b.cancel_entry_id
    where b.status <> 'draft'
    union all
    select 'expenses', e.id, l.id, e.status, e.business_date, ce.business_date, e.supplier_invoice_date, e.supplier_gstin is not null,
      e.overseas, coalesce(left(e.supplier_gstin, 2) = (select state_code from ours), false),
      l.gst_rate, l.taxable, l.cgst, l.sgst, l.igst, l.rcm_cgst, l.rcm_sgst, l.rcm_igst, l.credit_cgst, l.credit_sgst, l.credit_igst, l.credit_reason
    from radcore.expenses e join radcore.expense_lines l on l.expense_id = e.id
      left join radcore.journal_entries ce on ce.id = e.cancel_entry_id
    where e.status <> 'draft'
    union all
    -- A return's debit lowers what its bill line claimed: all its heads when the line claimed, none when it claimed nothing.
    select 'supplier_returns', r.id, d.id, r.status, r.business_date, coalesce(ce.business_date, (r.cancelled_at at time zone 'Asia/Kolkata')::date),
      b.supplier_invoice_date, b.supplier_gstin is not null, false,
      coalesce(left(b.supplier_gstin, 2) = (select state_code from ours), false),
      d.gst_rate, d.taxable, d.cgst, d.sgst, d.igst, null, null, null,
      case when bl.credit_reason is null then d.cgst else 0 end, case when bl.credit_reason is null then d.sgst else 0 end,
      case when bl.credit_reason is null then d.igst else 0 end, bl.credit_reason
    from radcore.supplier_returns r join radcore.supplier_return_debits d on d.return_id = r.id
      join radcore.purchase_bill_lines bl on bl.id = d.bill_line_id join radcore.purchase_bills b on b.id = d.bill_id
      left join radcore.journal_entries ce on ce.id = r.cancel_entry_id
    where r.status <> 'draft'
    union all
    -- A supplier's credit note (W12, ADR-011 §10) reverses its whole tax, as the note states it.
    select 'supplier_credits', c.id, l.id, c.status, c.business_date, null::date, c.note_date, c.supplier_gstin is not null, false,
      coalesce(left(c.supplier_gstin, 2) = (select state_code from ours), false), l.gst_rate, l.taxable, l.cgst, l.sgst, l.igst, null, null, null, l.cgst, l.sgst, l.igst, null
    from radcore.supplier_credits c join radcore.supplier_credit_lines l on l.credit_id = c.id)
  select document_table, document_id, line_id, business_date as document_date,
    case when document_table in ('supplier_returns', 'supplier_credits') then -1 else 1 end as sign, supplier_invoice_date, registered, overseas, intra_state,
    gst_rate, taxable, cgst, sgst, igst, rcm_cgst, rcm_sgst, rcm_igst, credit_cgst, credit_sgst, credit_igst, credit_reason
  from base
  union all
  select document_table, document_id, line_id, cancel_date, case when document_table in ('supplier_returns', 'supplier_credits') then 1 else -1 end, supplier_invoice_date,
    registered, overseas, intra_state, gst_rate, taxable, cgst, sgst, igst, rcm_cgst, rcm_sgst, rcm_igst, credit_cgst, credit_sgst,
    credit_igst, credit_reason
  from base where status = 'cancelled' and cancel_date is not null);--> statement-breakpoint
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
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.gst_inward_lines FROM radcore_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.gst_unpaid_credit FROM radcore_app;
