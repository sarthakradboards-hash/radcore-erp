// lib-platform's WhatsApp message tables (RAD-202, ADR-013 §1, §6): the templates a send may use, and the outbox of
// messages. SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { sql } from 'drizzle-orm';
import { check, index, integer, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { id, radcoreTable } from '../columns.ts';

/** A WhatsApp message template: its name and language as Meta has them, and how many `{{n}}` parameters it takes. Only an
 * `approved` one can be sent. `approval` comes from WhatsApp (the sync job), never from a person. */
export const messageTemplates = radcoreTable('message_templates', {
  id: id(),
  name: text().notNull(),
  language: text().notNull(),
  params: integer().notNull().default(0),
  approval: text().notNull().default('pending'),
}, (t) => [
  uniqueIndex('ux_message_templates_name_language').on(t.name, t.language),
  check('ck_message_templates_name', sql`${t.name} ~ '^[a-z][a-z0-9_]{0,59}$'`),
  check('ck_message_templates_language', sql`${t.language} ~ '^[a-z]{2}(_[A-Z]{2})?$'`),
  check('ck_message_templates_params', sql`${t.params} between 0 and 10`),
  check('ck_message_templates_approval', sql`${t.approval} in ('pending', 'approved', 'rejected')`),
]);

/** Every automatic WhatsApp message, one row (RC-184). It goes queued, sending, sent, delivered, read, or to failed (with
 * WhatsApp's code) or unknown (a call whose outcome isn't known), and a status never moves back. `about_*` names the record
 * it concerns. The row is kept for good. */
export const outboundMessages = radcoreTable('outbound_messages', {
  id: id(),
  templateId: uuid().notNull().references(() => messageTemplates.id, { onDelete: 'restrict' }),
  phone: text().notNull(),
  params: text().array().notNull(),
  status: text().notNull().default('queued'),
  // The id WhatsApp gave the send; its status webhooks name it.
  providerId: text(),
  errorCode: text(),
  aboutTable: text(),
  aboutId: uuid(),
  // When the row last went to sending, for the stuck watch.
  sendingAt: timestamp({ withTimezone: true }),
}, (t) => [
  uniqueIndex('ux_outbound_messages_provider_id').on(t.providerId),
  index('ix_outbound_messages_template').on(t.templateId),
  index('ix_outbound_messages_about').on(t.aboutTable, t.aboutId),
  index('ix_outbound_messages_created_by').on(t.createdBy, t.createdAt),
  index('ix_outbound_messages_sending').on(t.sendingAt),
  check('ck_outbound_messages_phone', sql`${t.phone} ~ '^\\+[1-9][0-9]{6,14}$'`),
  check('ck_outbound_messages_status', sql`${t.status} in ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'unknown')`),
  check('ck_outbound_messages_about', sql`(${t.aboutTable} is null) = (${t.aboutId} is null)`),
]);
