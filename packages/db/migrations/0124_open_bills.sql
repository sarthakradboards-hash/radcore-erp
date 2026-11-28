-- RAD-160 (ADR-009 §13): each open bill for the ageing, receivable or payable, with its due date (see views/open-bills.ts).
CREATE VIEW "radcore"."v_open_bills" AS (select b.party_id, b.side, b.document_table, b.document_id, b.bill_date,
    b.bill_date + coalesce(p.credit_days, (select (s.value #>> '{}')::int from radcore.settings s
      where s.key = 'accounts.default_credit_days'), 0) as due_date,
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
  left join radcore.v_document_paid d on d.document_table = b.document_table and d.document_id = b.document_id
  where b.amount - coalesce(d.paid, 0) > 0);
--> statement-breakpoint
-- A view is read, never written (as v_document_paid).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.v_open_bills FROM radcore_app;
