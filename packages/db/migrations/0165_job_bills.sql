CREATE VIEW "radcore"."v_job_bills" AS (select b.job_id, b.invoice_id, b.taxable, b.total, b.paid, b.total - b.paid as unpaid, b.model, b.category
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
    group by j.id, i.id, i.taxable, i.total, m.name, j.model_text, cat.name) as b);
--> statement-breakpoint
-- RAD-24's rule for a view's migration: no writing through a view (RAD-189, ADR-011 §11).
REVOKE INSERT, UPDATE, DELETE ON "radcore"."v_job_bills" FROM radcore_app;
