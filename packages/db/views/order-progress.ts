// How much of each confirmed or closed order is delivered and billed (RAD-256, ADR-007 §1), for the order list's two filters: each
// line's posted deliveries less posted returns, and its quantity on posted invoices, against what was ordered. A test holds it equal to
// the badges, which come from delivered.ts. It adds every line up once, since a filter may have to look at every order to find a few; so
// it isn't for reading one page, whose order ids wouldn't be pushed down into those sums.
import { sql } from 'drizzle-orm';
import { text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vOrderProgress = radcore.view('v_order_progress', {
  orderId: uuid(),
  delivered: text(),
  invoiced: text(),
}).as(sql`select o.id as order_id,
    case when bool_and(coalesce(g.qty, 0) - coalesce(b.qty, 0) >= l.qty) then 'all'
      when bool_and(coalesce(g.qty, 0) - coalesce(b.qty, 0) <= 0) then 'none' else 'part' end as delivered,
    case when bool_and(coalesce(i.qty, 0) >= l.qty) then 'all' when bool_and(coalesce(i.qty, 0) <= 0) then 'none' else 'part' end as invoiced
  from radcore.sales_orders o join radcore.sales_order_lines l on l.order_id = o.id
  left join (select dl.order_line_id as id, sum(dl.qty) as qty from radcore.delivery_lines dl
    join radcore.deliveries d on d.id = dl.delivery_id and d.status = 'posted' group by dl.order_line_id) g on g.id = l.id
  left join (select dl.order_line_id as id, sum(rl.qty) as qty from radcore.delivery_return_lines rl
    join radcore.delivery_returns r on r.id = rl.return_id and r.status = 'posted'
    join radcore.delivery_lines dl on dl.id = rl.delivery_line_id group by dl.order_line_id) b on b.id = l.id
  left join (select dl.order_line_id as id, sum(il.qty) as qty from radcore.invoice_lines il
    join radcore.invoices v on v.id = il.invoice_id and v.status = 'posted'
    join radcore.delivery_lines dl on dl.id = il.delivery_line_id group by dl.order_line_id) i on i.id = l.id
  where o.status in ('confirmed', 'closed')
  group by o.id`);
