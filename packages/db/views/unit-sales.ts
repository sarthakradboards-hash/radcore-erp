// Each unit we sold, with its buyer and sale date (ADR-011 §4, RAD-180): the business date of the posted invoice that
// billed its delivery line. The workshop works a device's warranty out from `sold_on`. Sold to a franchise (D-054), that
// is the date its rider bought it, and null until someone records it (unit_riders). A unit billed again after a cancel
// takes its live invoice; one delivered and not yet billed isn't here.
import { sql } from 'drizzle-orm';
import { boolean, date, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vUnitSales = radcore.view('v_unit_sales', {
  unitId: uuid(),
  itemId: uuid(),
  serialKey: text(),
  partyId: uuid(),
  invoicedOn: date({ mode: 'string' }),
  franchise: boolean(),
  soldOn: date({ mode: 'string' }),
}).as(sql`select u.id as unit_id, u.item_id, u.serial_key, i.party_id, min(i.business_date) as invoiced_on,
  bool_or(i.to_franchise) as franchise,
  case when bool_or(i.to_franchise) then min(r.bought_on) else min(i.business_date) end as sold_on
  from radcore.units u
  join radcore.invoice_lines l on l.delivery_line_id = u.sale_line_id
  join radcore.invoices i on i.id = l.invoice_id and i.status = 'posted'
  left join radcore.unit_riders r on r.unit_id = u.id and r.sale_line_id = u.sale_line_id
  group by u.id, u.item_id, u.serial_key, i.party_id`);
