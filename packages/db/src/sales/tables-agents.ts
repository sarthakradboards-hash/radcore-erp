// Agents and their commission rate (D-055). An agent is a supplier party; lib-sales holds the basis and figure.
import { sql } from 'drizzle-orm';
import { boolean, check, text, uuid } from 'drizzle-orm/pg-core';
import { money, radcoreTable } from '../columns.ts';
import { parties } from '../accounts/tables.ts';

export const agents = radcoreTable('agents', {
  partyId: uuid().primaryKey().references(() => parties.id, { onDelete: 'restrict' }),
  // 'percent' of the value before GST, or a 'fixed' amount per scooter.
  basis: text().notNull(),
  figure: money().notNull(),
  active: boolean().notNull().default(true),
}, (t) => [
  check('ck_agents_basis', sql`${t.basis} in ('percent', 'fixed')`),
  check('ck_agents_figure_range', sql`${t.figure} > 0 and (${t.basis} <> 'percent' or ${t.figure} <= 100)`),
]);
