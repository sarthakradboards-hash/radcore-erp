// Each unit we sold, with its buyer and sale date (ADR-011 §4, RAD-180): the business date of the posted invoice that
// billed its delivery line. The workshop works a device's warranty out from it. A unit billed again after a cancel
// takes its live invoice; one delivered and not yet billed isn't here.
import { sql } from 'drizzle-orm';
import { date, text, uuid } from 'drizzle-orm/pg-core';
import { radcore } from '../src/columns.ts';

export const vUnitSales = radcore.view('v_unit_sales', {
  unitId: uuid(),
  itemId: uuid(),
  serialKey: text(),
  partyId: uuid(),
  soldOn: date({ mode: 'string' }),
}).as(sql`select u.id as unit_id, u.item_id, u.serial_key, i.party_id, min(i.business_date) as sold_on
  from radcore.units u
  join radcore.invoice_lines l on l.delivery_line_id = u.sale_line_id
  join radcore.invoices i on i.id = l.invoice_id and i.status = 'posted'
  group by u.id, u.item_id, u.serial_key, i.party_id`);
