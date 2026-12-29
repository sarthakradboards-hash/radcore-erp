CREATE VIEW "radcore"."v_order_progress" AS (select o.id as order_id, p.delivered, p.invoiced
  from radcore.sales_orders o cross join lateral (
    select case when bool_and(x.net >= x.qty) then 'all' when bool_and(x.net <= 0) then 'none' else 'part' end as delivered,
      case when bool_and(x.billed >= x.qty) then 'all' when bool_and(x.billed <= 0) then 'none' else 'part' end as invoiced
    from (select l.qty,
      coalesce((select sum(dl.qty) from radcore.delivery_lines dl join radcore.deliveries d on d.id = dl.delivery_id and d.status = 'posted'
        where dl.order_line_id = l.id), 0)
      - coalesce((select sum(rl.qty) from radcore.delivery_lines dl join radcore.delivery_return_lines rl on rl.delivery_line_id = dl.id
        join radcore.delivery_returns r on r.id = rl.return_id and r.status = 'posted' where dl.order_line_id = l.id), 0) as net,
      coalesce((select sum(il.qty) from radcore.delivery_lines dl join radcore.invoice_lines il on il.delivery_line_id = dl.id
        join radcore.invoices i on i.id = il.invoice_id and i.status = 'posted' where dl.order_line_id = l.id), 0) as billed
      from radcore.sales_order_lines l where l.order_id = o.id) as x) as p
  where o.status in ('confirmed', 'closed'));--> statement-breakpoint
-- A view over the documents, read only (ADR-005 §7a), as v_delivery_left is.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.v_order_progress FROM radcore_app;
