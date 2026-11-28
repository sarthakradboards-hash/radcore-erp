// Each bill still open, receivable or payable (RAD-160, ADR-009 §13; ADR-005 §7a), for the ageing: a charge document
// (allocatable_documents' `charge` rows: invoices, purchase bills, expenses on credit) posted to Debtors or Creditors
// with its party, live (neither reversed nor a reversal), less what's been paid on it (v_document_paid). Its due date
// is its date plus the party's credit days, else the setting accounts.default_credit_days (0 when unset, as
// lib-accounts' DEFAULT_CREDIT_DAYS). The same rule as lib-accounts' rules/collect.ts openBills, in one read.
import { sql } from 'drizzle-orm';
import { date, numeric, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vOpenBills = radcore.view('v_open_bills', {
  partyId: uuid(),
  side: text(),
  documentTable: text(),
  documentId: uuid(),
  billDate: date({ mode: 'string' }),
  dueDate: date({ mode: 'string' }),
  amount: numeric(),
  paid: numeric(),
  open: numeric(),
}).as(sql`select b.party_id, b.side, b.document_table, b.document_id, b.bill_date,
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
  where b.amount - coalesce(d.paid, 0) > 0`);
