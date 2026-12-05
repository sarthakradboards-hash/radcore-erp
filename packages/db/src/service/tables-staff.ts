// lib-service's technicians (ADR-011 §5, §9, §11; W3 RAD-182): who repairs which product types, and whose turn is next.
// A technician is a user (lib-platform's); their jobs are those whose `technician_id` names them.
import { boolean, index, primaryKey, uuid } from 'drizzle-orm/pg-core';
import { radcoreTable } from '../columns.ts';
import { users } from '../platform/tables.ts';
import { productTypes } from './tables-setup.ts';

/** A person set up as a technician. Switched off, they're given no new job; removed only with no open job. */
export const technicians = radcoreTable('technicians', {
  userId: uuid().primaryKey().references(() => users.id, { onDelete: 'restrict' }),
  active: boolean().notNull().default(true),
});

/** The product types a technician repairs: the round robin gives them that type's jobs. */
export const technicianSkills = radcoreTable('technician_skills', {
  userId: uuid().notNull().references(() => technicians.userId, { onDelete: 'cascade' }),
  productTypeId: uuid().notNull().references(() => productTypes.id, { onDelete: 'restrict' }),
}, (t) => [
  primaryKey({ name: 'pk_technician_skills', columns: [t.userId, t.productTypeId] }),
  index('ix_technician_skills_product_type').on(t.productTypeId),
]);

/** Each product type's round robin: the technician last given one of its jobs. Its row is the type's turn (ADR-011 §9). */
export const assignmentTurns = radcoreTable('assignment_turns', {
  productTypeId: uuid().primaryKey().references(() => productTypes.id, { onDelete: 'restrict' }),
  lastUserId: uuid(),
});
