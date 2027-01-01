// lib-crm's tables (ADR-001 §3, §5). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument or a generated column.
import { isNull, sql } from 'drizzle-orm';
import { boolean, check, date, index, primaryKey, smallint, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, money, radcoreTable } from '../columns.ts';
import { parties } from '../accounts/tables.ts';
import { webhookDeliveries } from '../platform/tables.ts';

// The CRM's lists, kept up under leads:setup (M3-05, RAD-109; ADR-001 §8c): switched off, never deleted. Each name's
// key folds case and runs of spaces.

/** Why a lead was lost. */
export const leadLostReasons = radcoreTable('lead_lost_reasons', {
  id: id(),
  label: boundedText({ max: 80 }).notNull(),
  active: boolean().notNull().default(true),
  labelKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(label, '[[:space:]]+', ' ', 'g')))`),
}, (t) => [uniqueIndex('ux_lead_lost_reasons_label_key').on(t.labelKey)]);

export const followUpPlans = radcoreTable('follow_up_plans', {
  id: id(),
  name: boundedText({ max: 60 }).notNull(),
  active: boolean().notNull().default(true),
  nameKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))`),
}, (t) => [uniqueIndex('ux_follow_up_plans_name_key').on(t.nameKey)]);

/** A plan's steps: each falls `afterDays` after the one before, the first after the day a lead is put on the plan. */
export const followUpPlanSteps = radcoreTable('follow_up_plan_steps', {
  planId: uuid().notNull().references(() => followUpPlans.id),
  step: smallint().notNull(),
  afterDays: smallint().notNull(),
  note: boundedText({ max: 200 }),
}, (t) => [
  primaryKey({ columns: [t.planId, t.step] }),
  check('ck_follow_up_plan_steps_step', sql`${t.step} between 1 and 20`),
  check('ck_follow_up_plan_steps_after_days', sql`${t.afterDays} between 1 and 365`),
]);

/** A quick reply: plain text the screen opens in WhatsApp. Its placeholders are M3-06's. */
export const quickReplies = radcoreTable('quick_replies', {
  id: id(),
  title: boundedText({ max: 60 }).notNull(),
  body: boundedText({ max: 1000 }).notNull(),
  active: boolean().notNull().default(true),
  titleKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(title, '[[:space:]]+', ' ', 'g')))`),
}, (t) => [uniqueIndex('ux_quick_replies_title_key').on(t.titleKey)]);

/** Where enquiries come from (M3-06, RAD-110): a seeded row per door (`door_channel`), and any a person adds for
 * capture by hand or at the counter. An ignored door's enquiries are set aside (lead_set_asides). Only an outside door
 * can be ignored (RC-212), so orders never are: the CHECK is the guarantee. */
export const leadSources = radcoreTable('lead_sources', {
  id: id(),
  name: boundedText({ max: 80 }).notNull(),
  nameKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))`),
  channel: text().notNull(),
  doorChannel: text().unique(),
  active: boolean().notNull().default(true),
  ignored: boolean().notNull().default(false),
}, (t) => [
  uniqueIndex('ux_lead_sources_name_key').on(t.nameKey),
  // lib-crm's LEAD_SOURCES, written out (L1).
  check('ck_lead_sources_channel', sql`${t.channel} in ('manual', 'walk_in', 'form', 'meta', 'google', 'whatsapp', 'qr')`),
  check('ck_lead_sources_door', sql`${t.doorChannel} is null or ${t.doorChannel} = ${t.channel}`),
  check('ck_lead_sources_added', sql`${t.doorChannel} is not null or ${t.channel} in ('manual', 'walk_in')`),
  check('ck_lead_sources_ignorable', sql`not ${t.ignored} or ${t.channel} in ('form', 'meta', 'google', 'whatsapp', 'qr')`),
]);

/** A campaign (M3-06, RAD-110). Its token (`/enquiry?c=<token>`) sits on posters: an identifier, not a secret, that
 * only tags an enquiry. An ended one's token still records the enquiry, with no campaign (the architect). */
export const campaigns = radcoreTable('campaigns', {
  id: id(), createdAt: createdMoment(),
  name: boundedText({ max: 80 }).notNull(),
  nameKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))`),
  sourceId: uuid().notNull().references(() => leadSources.id, { onDelete: 'restrict' }),
  token: text().notNull().unique(),
  endedAt: timestamp({ withTimezone: true }),
}, (t) => [
  uniqueIndex('ux_campaigns_name_key').on(t.nameKey),
  index('ix_campaigns_source').on(t.sourceId),
  check('ck_campaigns_token', sql`${t.token} ~ '^[A-Za-z0-9_-]{22}$'`),
]);

/** Spend on a campaign or source over a range of days (M3-06), for cost per lead only: the bill itself is booked through
 * purchases, so nothing is counted twice. */
export const adSpend = radcoreTable('ad_spend', {
  id: id(), createdAt: createdMoment(),
  campaignId: uuid().references(() => campaigns.id, { onDelete: 'restrict' }),
  sourceId: uuid().references(() => leadSources.id, { onDelete: 'restrict' }),
  fromDate: date({ mode: 'string' }).notNull(),
  toDate: date({ mode: 'string' }).notNull(),
  amount: money().notNull(),
  note: boundedText({ max: 200 }),
}, (t) => [
  index('ix_ad_spend_campaign').on(t.campaignId, t.fromDate),
  index('ix_ad_spend_source').on(t.sourceId, t.fromDate),
  check('ck_ad_spend_one', sql`(${t.campaignId} is null) <> (${t.sourceId} is null)`),
  check('ck_ad_spend_range', sql`${t.toDate} >= ${t.fromDate}`),
  check('ck_ad_spend_positive', sql`${t.amount} > 0`),
]);

/** A lead (M3-02, RAD-106): one per E.164 phone number, so a repeat enquiry joins it (RC-142); the unique index is the
 * lock on the number. The owner (`user:<id>`) is E7's scope. Notes are staff's words; an outsider's are in
 * lead_enquiries (RC-173). Pipeline: M3-05, RAD-109. `followUpToldOn`: so its owner is told once. */
export const leads = radcoreTable('leads', {
  id: id(),
  // The party in Masters this lead became when it was quoted (RAD-229).
  partyId: uuid().references(() => parties.id, { onDelete: 'restrict' }),
  phone: text().notNull(),
  name: boundedText({ max: 120 }),
  email: boundedText({ max: 254 }),
  owner: text(),
  followUpOn: date({ mode: 'string' }),
  /** A repeat moves it, which locks the lead's row while the enquiry is saved. */
  lastEnquiryAt: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
  notes: boundedText({ max: 2000 }),
  /** The model or product they want, as staff heard it: free text, as it often isn't an item yet (D-010). */
  modelWanted: boundedText({ max: 120 }),
  stage: text().notNull().default('new'),
  lostReasonId: uuid().references(() => leadLostReasons.id, { onDelete: 'restrict' }),
  value: money(),
  score: smallint(),
  planId: uuid().references(() => followUpPlans.id, { onDelete: 'restrict' }),
  planStep: smallint(),
  followUpToldOn: date({ mode: 'string' }),
}, (t) => [
  uniqueIndex('ux_leads_phone').on(t.phone),
  index('ix_leads_owner_follow_up').on(t.owner, t.followUpOn),
  index('ix_leads_lost_reason').on(t.lostReasonId),
  index('ix_leads_plan').on(t.planId),
  index('ix_leads_party').on(t.partyId),
  check('ck_leads_phone', sql`${t.phone} ~ '^[+][1-9][0-9]{6,14}$'`),
  check('ck_leads_owner', sql`${t.owner} ~ '^user:[0-9a-f-]{36}$'`),
  check('ck_leads_stage', sql`${t.stage} in ('new', 'contacted', 'interested', 'meeting_booked', 'converted', 'lost')`),
  check('ck_leads_lost_with_reason', sql`(${t.stage} = 'lost') = (${t.lostReasonId} is not null)`),
  check('ck_leads_score', sql`${t.score} between 0 and 100`),
  check('ck_leads_plan_whole', sql`(${t.planId} is null) = (${t.planStep} is null)`),
]);

/** Each enquiry a lead made (M3-03). `message` is the outsider's own text, never in a staff field, so nothing reads it as
 * staff's words or an instruction; shown as text only (RC-173). */
export const leadEnquiries = radcoreTable('lead_enquiries', {
  id: id(),
  leadId: uuid().notNull().references(() => leads.id),
  source: text().notNull(),
  // For cost per lead (M3-06, RAD-110).
  sourceId: uuid().notNull().references(() => leadSources.id, { onDelete: 'restrict' }),
  campaignId: uuid().references(() => campaigns.id, { onDelete: 'restrict' }),
  message: boundedText({ max: 2000 }),
  receivedAt: timestamp({ withTimezone: true }).notNull(),
}, (t) => [
  index('ix_lead_enquiries_lead').on(t.leadId, t.receivedAt),
  index('ix_lead_enquiries_source').on(t.sourceId, t.receivedAt),
  index('ix_lead_enquiries_campaign').on(t.campaignId, t.receivedAt),
  check('ck_lead_enquiries_source', sql`${t.source} in ('manual', 'walk_in', 'form', 'meta', 'google', 'whatsapp', 'qr')`),
]);

/** What staff did on a lead, for its timeline (M3-05); written once. The lead's other changes are in the audit trail. */
export const leadActivities = radcoreTable('lead_activities', {
  id: id(),
  leadId: uuid().notNull().references(() => leads.id),
  kind: text().notNull(),
  stage: text(),
  note: boundedText({ max: 2000 }),
  // A Lost move's reason, or a hand-over's new owner by name (none: handed back to no one), as it was then (D-079).
  subject: boundedText({ max: 200 }),
}, (t) => [
  index('ix_lead_activities_lead').on(t.leadId, t.createdAt),
  check('ck_lead_activities_kind', sql`${t.kind} in ('follow_up', 'quick_reply', 'stage', 'owner')`),
  check('ck_lead_activities_stage', sql`(${t.kind} = 'stage') = (${t.stage} is not null)`),
]);

/** An enquiry from an ignored source (M3-06, RAD-110; the architect on RC-212): never a lead nor told to anyone, but
 * seen under leads:setup, phones masked, so nothing disappears unseen. Un-ignoring doesn't bring them back. */
export const leadSetAsides = radcoreTable('lead_set_asides', {
  id: id(),
  sourceId: uuid().notNull().references(() => leadSources.id, { onDelete: 'restrict' }),
  campaignId: uuid().references(() => campaigns.id, { onDelete: 'restrict' }),
  phone: text().notNull(),
  name: boundedText({ max: 120 }),
  email: boundedText({ max: 254 }),
  message: boundedText({ max: 2000 }),
  // Text, for the list's keyset cursor (#316, #325).
  receivedAt: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
}, (t) => [
  index('ix_lead_set_asides_received').on(t.receivedAt, t.id),
  index('ix_lead_set_asides_source').on(t.sourceId),
  index('ix_lead_set_asides_campaign').on(t.campaignId),
  check('ck_lead_set_asides_phone', sql`${t.phone} ~ '^[+][1-9][0-9]{6,14}$'`),
]);

/** A Meta lead: the webhook says only that it exists, so it waits here for its Graph API fetch (RAD-107, RAD-200), and
 * `fetched_at` says it was made a lead. The key also lets the catch-up skip any lead already in. */
export const metaLeadWaits = radcoreTable('meta_lead_waits', {
  leadgenId: text().primaryKey(),
  formId: text(),
  pageId: text(),
  // Null for a lead the catch-up fetched, which no webhook announced (RAD-200).
  deliveryId: uuid().references(() => webhookDeliveries.id),
  receivedAt: timestamp({ withTimezone: true }).notNull(),
  fetchedAt: timestamp({ withTimezone: true }),
}, (t) => [
  index('ix_meta_lead_waits_delivery').on(t.deliveryId),
  index('ix_meta_lead_waits_waiting').on(t.receivedAt).where(isNull(t.fetchedAt)),
  check('ck_meta_lead_waits_leadgen_id', sql`${t.leadgenId} ~ '^[0-9]{1,30}$'`),
]);
