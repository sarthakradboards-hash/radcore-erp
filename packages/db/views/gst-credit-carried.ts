// The credit each month carried into the next one's 3B (M5-06, RAD-155; ADR-010 §7, §1): each filed 3B's 6.1 credit
// left, from the live filing's snapshot (RAD-164), so a month filed late still passes it on; and for the month before
// the cut-over (RAD-162; the architect on #558), what the unreversed posted opening brought in on each Input GST head.
import { sql } from 'drizzle-orm';
import { date, numeric } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vGstCreditCarried = radcore.view('gst_credit_carried', {
  month: date({ mode: 'string' }),
  igst: numeric(),
  cgst: numeric(),
  sgst: numeric(),
  cess: numeric(),
}).as(sql`select month, (snapshot #>> '{gstr3b,t61,carried,igst}')::numeric as igst, (snapshot #>> '{gstr3b,t61,carried,cgst}')::numeric as cgst,
    (snapshot #>> '{gstr3b,t61,carried,sgst}')::numeric as sgst, (snapshot #>> '{gstr3b,t61,carried,cess}')::numeric as cess
  from radcore.gst_filings where return = 'gstr3b' and undone_at is null and snapshot ? 'gstr3b'
  union all
  select date_trunc('month', e.business_date)::date as month,
    sum(l.debit - l.credit) filter (where a.system_key = 'input_igst') as igst,
    sum(l.debit - l.credit) filter (where a.system_key = 'input_cgst') as cgst,
    sum(l.debit - l.credit) filter (where a.system_key = 'input_sgst') as sgst,
    sum(l.debit - l.credit) filter (where a.system_key = 'input_cess') as cess
  from radcore.journal_entries e
  join radcore.opening_balances o on o.id = e.source_id and o.kind = 'balances' and o.status = 'posted' and o.posted_entry_id = e.id
  join radcore.journal_lines l on l.entry_id = e.id
  join radcore.accounts a on a.id = l.account_id
  where e.kind = 'opening' and e.source_table = 'opening_balances'
    and a.system_key in ('input_igst', 'input_cgst', 'input_sgst', 'input_cess')
    and not exists (select 1 from radcore.journal_entries r where r.reverses_entry_id = e.id)
  group by date_trunc('month', e.business_date)`);
