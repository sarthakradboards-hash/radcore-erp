// What each billed job was billed and what is paid (ADR-011 §6, §11, RAD-189): the job's live invoice (the hand-back bill or
// "Bill again"; at most one), its taxable value and total, the payments and credits applied to it (as v_document_paid sums
// them), and what is still owed. The model's name and its category (the shop's category) come with it, for the revenue figures.
// Read from the tables alone; a job with no live invoice has no row.
import { sql } from 'drizzle-orm';
import { numeric, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vJobBills = radcore.view('v_job_bills', {
  jobId: uuid(),
  invoiceId: uuid(),
  taxable: numeric(),
  total: numeric(),
  paid: numeric(),
  unpaid: numeric(),
  model: text(),
  category: text(),
}).as(sql`select b.job_id, b.invoice_id, b.taxable, b.total, b.paid, b.total - b.paid as unpaid, b.model, b.category
  from (select j.id as job_id, i.id as invoice_id, i.taxable, i.total,
      coalesce((select sum(case a.direction when 'apply' then a.amount else -a.amount end) from radcore.payment_allocations a
        where a.document_table = 'invoices' and a.document_id = i.id), 0)
      + coalesce((select sum(case c.direction when 'apply' then c.amount else -c.amount end) from radcore.credit_applications c
        where c.document_table = 'invoices' and c.document_id = i.id), 0) as paid,
      coalesce(m.name, j.model_text) as model, cat.name as category
    from radcore.jobs j
    join radcore.delivery_lines dl on dl.delivery_id = j.delivery_id
    join radcore.invoice_lines il on il.delivery_line_id = dl.id
    join radcore.invoices i on i.id = il.invoice_id and i.status = 'posted'
    left join radcore.items m on m.id = j.item_id
    left join radcore.item_categories cat on cat.id = m.category_id
    group by j.id, i.id, i.taxable, i.total, m.name, j.model_text, cat.name) as b`);
