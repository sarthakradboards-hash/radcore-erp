// The partitioned logs, for typed reads only (ADR-005 §8, §7c): hand-written migrations (0011, 0014) make them, and
// this file is outside drizzle.config.ts's schema glob so generate leaves them alone.
import { bigint, inet, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { json, radcore } from '../columns.ts';

/** Every change to an audited table (RAD-30), written only by the audit trigger. `owner_id` is a part row's record
 * (audit_attach's `owner =>`, RAD-38). */
export const auditLog = radcore.table('audit_log', {
  id: uuid().notNull(),
  // A string, keeping the microseconds (momentKey).
  occurredAt: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
  // The order rows were written, which occurred_at (a transaction's start) isn't.
  seq: bigint({ mode: 'number' }).notNull(),
  tableName: text().notNull(),
  recordId: text().notNull(),
  ownerId: text(),
  op: text().notNull(),
  changed: json().notNull(),
  createdBy: text().notNull(),
  // change_reasons' id, from app.reason_id (RAD-36).
  reasonId: uuid(),
});

/** Security events (RAD-31), written only through record_event. */
export const eventLog = radcore.table('event_log', {
  id: uuid().notNull(),
  occurredAt: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
  seq: bigint({ mode: 'number' }).notNull(),
  kind: text().notNull(),
  userId: uuid(),
  device: text(),
  detail: json().notNull(),
  loginName: text().notNull(),
  clientAddr: inet(),
  createdAt: timestamp({ withTimezone: true }).notNull(),
  createdBy: text().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull(),
  updatedBy: text().notNull(),
});
