// Who rode a franchise's vehicle away (D-054, RAD-278): the franchise has no login, so our staff record it. Held against
// the sale line the unit left on, so a return ends it with nothing to update. The rider's name and phone are pii().
import { date, index, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, radcoreTable } from '../columns.ts';
import { deliveryLines } from '../sales/tables.ts';
import { units } from '../stock/tables.ts';

export const unitRiders = radcoreTable('unit_riders', {
  id: id(),
  unitId: uuid().notNull().references(() => units.id, { onDelete: 'restrict' }),
  saleLineId: uuid().notNull().references(() => deliveryLines.id, { onDelete: 'restrict' }),
  name: boundedText({ max: 200 }).notNull(),
  phone: text().notNull(),
  boughtOn: date({ mode: 'string' }).notNull(),
}, (t) => [uniqueIndex('ux_unit_riders_sale').on(t.unitId, t.saleLineId), index('ix_unit_riders_sale_line').on(t.saleLineId)]);
