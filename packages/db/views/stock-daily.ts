// Each item's quantity moved on each business date, in less out, for lib-accounts' parallel-month stock compare
// (RAD-167; ADR-001 §5's cross-module read). Stock-owned. Quantity only: no cost.
import { sql } from 'drizzle-orm';
import { date, numeric, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vStockDaily = radcore.view('v_stock_daily', {
  itemId: uuid(),
  name: text(),
  businessDate: date({ mode: 'string' }),
  qty: numeric(),
}).as(sql`select m.item_id, i.name, m.business_date, sum(case when m.direction = 'out' then -m.qty else m.qty end) as qty
  from radcore.stock_movements m join radcore.items i on i.id = m.item_id
  group by m.item_id, i.name, m.business_date`);
