// lib-platform's tables (ADR-001 §3). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument.
import { isNotNull, isNull, sql } from 'drizzle-orm';
import { boolean, check, index, integer, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { boundedText, createdMoment, id, json, radcoreTable } from '../columns.ts';

/** Settings, and nothing else (RC-161): one row per defineSetting, keyed `<module>.<name>`. Job state and the period
 * lock have tables of their own, so none can overwrite another. */
export const settings = radcoreTable('settings', {
  key: text().primaryKey(),
  value: json().notNull(),
}, (t) => [check('ck_settings_key', sql`${t.key} ~ '^(platform|hr|gst|ops|accounts|crm|stock|payroll|purchasing|sales|service)\\.[a-z][a-z0-9_]*$'`)]);

/** Stored secrets (RC-213, RAD-65), encrypted by createSecrets for this row's place (`secrets`, `ciphertext`, `id`), so
 * a ciphertext copied into another row doesn't decrypt. `name` isn't unique (two Shopify shops); `key_id` lets a
 * rotation find what an old key holds. The read-only login can't see this table. */
export const secrets = radcoreTable('secrets', {
  id: id(),
  name: text().notNull(),
  ciphertext: text().notNull(),
  keyId: text().notNull(),
  expiresAt: timestamp({ withTimezone: true }),
}, (t) => [
  check('ck_secrets_name', sql`${t.name} ~ '^(platform|hr|gst|ops|accounts|crm|stock|payroll|purchasing|sales|service)\\.[a-z][a-z0-9_]*$'`),
  index('ix_secrets_expires_at').on(t.expiresAt).where(isNotNull(t.expiresAt)),
]);

/** An integration's secret by name (RAD-107), read per request so a rotation applies at once, encrypted for its place
 * as `secrets` are. Set by the owner login (tools/set-secret.ts); the app login only reads it, the read-only can't. */
export const integrationSecrets = radcoreTable('integration_secrets', {
  name: text().primaryKey(),
  ciphertext: text().notNull(),
  keyId: text().notNull(),
}, (t) => [
  check('ck_integration_secrets_name', sql`${t.name} ~ '^(platform|hr|gst|ops|accounts|crm|stock|payroll|purchasing|sales|service)\\.[a-z][a-z0-9_]*$'`),
]);

/** Saved-once (ADR-001 §6, §7a; RAD-27, RC-132): an Idempotency-Key claimed in the write's own transaction under the
 * primary key, so a repeat waits for the first, then replays its answer or runs if it rolled back. The same key with
 * another input hash is refused. A route whose answer holds a secret keeps nothing (`storesAnswer: false`, RAD-32). */
export const savedOnce = radcoreTable('saved_once', {
  principal: text().notNull(),
  route: text().notNull(),
  key: uuid().notNull(),
  inputHash: text().notNull(),
  answer: json(),
  kept: boolean().notNull().default(false),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
}, (t) => [
  primaryKey({ name: 'pk_saved_once', columns: [t.principal, t.route, t.key] }),
  check('ck_saved_once_input_hash', sql`${t.inputHash} ~ '^[0-9a-f]{64}$'`),
  index('ix_saved_once_expires_at').on(t.expiresAt),
]);

/** The people who sign in (M1-14): `email_key` keeps addresses apart whatever the case (RC-045). `password_hash` is
 * Argon2id (ADR-003), null until the person sets one from their invite. */
export const users = radcoreTable('users', {
  id: id(),
  email: boundedText({ max: 254 }).notNull(),
  emailKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(email))`),
  displayName: boundedText({ max: 120 }).notNull(),
  passwordHash: text(),
  passwordSetAt: timestamp({ withTimezone: true }),
  status: text().notNull().default('invited'),
  // Their one role, given when they're invited (RAD-35).
  role: text().notNull().references(() => roles.key, { onDelete: 'restrict' }),
  // Approval rules refuse a decider whose role is newer than the request (RAD-35).
  roleSince: timestamp({ withTimezone: true }),
}, (t) => [
  check('ck_users_status', sql`${t.status} in ('invited', 'active', 'disabled')`),
  // Active has a password, invited none; disabled either, as an invite can be deactivated (RAD-36).
  check('ck_users_password', sql`(${t.status} <> 'active' or ${t.passwordHash} is not null) and (${t.status} <> 'invited' or ${t.passwordHash} is null)`),
  uniqueIndex('ux_users_email_key').on(t.emailKey),
  index('ix_users_role').on(t.role),
]);

/** Roles (RAD-35, M1-17): `key` never changes; no two names look alike (RAD-83, RC-044). Second factor: D-19. */
export const roles = radcoreTable('roles', {
  key: text().primaryKey(),
  name: boundedText({ max: 60 }).notNull(),
  nameKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))`),
  description: boundedText({ max: 500 }).notNull(),
  secondFactorRequired: boolean().notNull().default(false),
}, (t) => [check('ck_roles_key', sql`${t.key} ~ '^[a-z][a-z_]{1,31}$'`), uniqueIndex('ux_roles_name_key').on(t.nameKey)]);

// An allOnly key (parties:contact, RAD-90, ...) is granted only at `all`.
const scopeCheck = (name: string, t: { permission: AnyPgColumn; scope: AnyPgColumn }) => check(`ck_${name}_scope`, sql`${t.scope} in ('all', 'own') and (${t.permission} not in ('parties:contact', 'suppliers:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'units:register', 'attendance:read', 'attendance:write', 'leave:approve', 'invoices:extend_due', 'payments:approve', 'journal:approve', 'prices:approve', 'payroll:approve') or ${t.scope} = 'all')`);

/** The built-in roles' templates (RAD-83): the grants each shipped with, seeded; a reset restores them. */
export const roleTemplates = radcoreTable('role_templates', {
  role: text().notNull().references(() => roles.key, { onDelete: 'restrict' }),
  permission: text().notNull(), scope: text().notNull(),
}, (t) => [primaryKey({ name: 'pk_role_templates', columns: [t.role, t.permission] }), scopeCheck('role_templates', t)]);

/** What a role may do (RAD-35, ADR-001 §6a): a permission at `all` records, or `own`, the ones the person owns. */
export const roleGrants = radcoreTable('role_grants', {
  role: text().notNull().references(() => roles.key, { onDelete: 'cascade' }),
  permission: text().notNull(),
  scope: text().notNull(),
}, (t) => [
  primaryKey({ name: 'pk_role_grants', columns: [t.role, t.permission] }),
  check('ck_role_grants_permission', sql`${t.permission} ~ '^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$'`),
  scopeCheck('role_grants', t),
]);

/** One-time links (RAD-61, RAD-64): an invite and a password reset. Only the token's SHA-256 is stored; single-use,
 * expiring, and neither starts a session. */
const linkToken = <TName extends string>(name: TName) => radcoreTable(name, {
  id: id(),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'restrict' }),
  tokenHash: text().notNull(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  usedAt: timestamp({ withTimezone: true }),
  // The job that emailed it (RAD-32): a job run twice finds its own row and sends nothing more.
  jobId: uuid(),
  // A link minted but never sent is spent and replaced on the job's retry.
  sentAt: timestamp({ withTimezone: true }),
}, (t) => [
  check(`ck_${name}_token_hash`, sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
  uniqueIndex(`ux_${name}_token_hash`).on(t.tokenHash),
  uniqueIndex(`ux_${name}_job_id`).on(t.jobId),
  index(`ix_${name}_user_id`).on(t.userId),
]);
export const invites = linkToken('invites');
export const passwordResets = linkToken('password_resets');

/** The jobs outbox (ADR-002 §4, RAD-44): a save that rolls back queues nothing. The relay hands committed rows to
 * pg-boss under the row's id and deletes them (ADR-005 §7). A row pg-boss won't take backs off, then is set aside
 * (`dead_at`) with an alert, so it never blocks the jobs behind it. Payloads may be personal: the read-only login can't. */
export const jobsOutbox = radcoreTable('jobs_outbox', {
  id: id(),
  name: text().notNull(),
  data: json().notNull(),
  principal: text().notNull(),
  requestId: text().notNull(),
  attempts: integer().notNull().default(0),
  nextAttemptAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  deadAt: timestamp({ withTimezone: true }),
}, (t) => [
  check('ck_jobs_outbox_name', sql`${t.name} ~ '^[a-z][a-z0-9-]*(\\.[a-z][a-z0-9-]*)*$'`),
  check('ck_jobs_outbox_attempts', sql`${t.attempts} >= 0`),
  index('ix_jobs_outbox_due').on(t.nextAttemptAt).where(isNull(t.deadAt)),
]);

/** Webhook deliveries (ADR-001 §8a, RAD-45, RC-084): stored once before they're answered, handed to their job through
 * the outbox. Two unique indexes are the replay guard: the provider's id, and the signed body's SHA-256, as many send
 * the id in an unsigned header a resender could change (auditor-2, RC-084). The read-only login can't read it. */
export const webhookDeliveries = radcoreTable('webhook_deliveries', {
  id: id(), createdAt: createdMoment(),
  source: text().notNull(),
  deliveryId: text().notNull(),
  bodySha256: text().notNull(),
  payload: text().notNull(),
  processedAt: timestamp({ withTimezone: true }),
  // How the job ended (ADR-013 §4), set with processed_at; `note` says why for held, stale and refused.
  outcome: text(),
  note: boundedText({ max: 500 }),
}, (t) => [
  check('ck_webhook_deliveries_outcome', sql`${t.outcome} in ('done', 'held', 'stale', 'refused')`),
  uniqueIndex('ux_webhook_deliveries_source_delivery_id').on(t.source, t.deliveryId),
  uniqueIndex('ux_webhook_deliveries_source_body_sha256').on(t.source, t.bodySha256),
  check('ck_webhook_deliveries_body_sha256', sql`${t.bodySha256} ~ '^[0-9a-f]{64}$'`),
  index('ix_webhook_deliveries_unprocessed').on(t.createdAt).where(isNull(t.processedAt)),
]);
/** What each outside source's last connection check found (ADR-013 §7, RC-213): one row per source, written by the checks
 * (M7-08) and read by the daily expiry watch. It holds no secret, only when a token ends where the provider says. */
export const integrationChecks = radcoreTable('integration_checks', {
  source: text().primaryKey(),
  checkedAt: timestamp({ withTimezone: true }).notNull(),
  okAt: timestamp({ withTimezone: true }),
  errorCode: text(),
  expiresAt: timestamp({ withTimezone: true }),
});
/** Approvals (maker-checker, RAD-38, RC-037): an approval goes through only if the record still hashes to
 * `version_digest` and the approver's screen saw the same. A new request supersedes the pending one. */
export const approvals = radcoreTable('approvals', {
  id: id(),
  kind: text().notNull(),
  recordId: uuid().notNull(),
  // A digest, not a secret: named so, since the audit rules treat a `*hash*` column as one to redact (ADR-005 §7c).
  versionDigest: text().notNull(),
  requestedBy: text().notNull(),
  status: text().notNull().default('pending'),
  decidedBy: text(),
  decidedAt: timestamp({ withTimezone: true }),
  reason: boundedText({ max: 500 }),
}, (t) => [
  check('ck_approvals_kind', sql`${t.kind} ~ '^[a-z][a-z0-9-]*$'`),
  check('ck_approvals_version_digest', sql`${t.versionDigest} ~ '^[0-9a-f]{64}$'`),
  check('ck_approvals_status', sql`${t.status} in ('pending', 'approved', 'rejected', 'superseded')`),
  // A trigger (0218) allows decided_by = requested_by for the Owner alone, never on pay or closed books (D-041; RC-037 otherwise).
  check('ck_approvals_decided', sql`(${t.status} = 'pending') = (${t.decidedAt} is null)
    and (${t.status} in ('approved', 'rejected')) = (${t.decidedBy} is not null)`),
  uniqueIndex('ux_approvals_pending').on(t.kind, t.recordId).where(isNull(t.decidedAt)),
  index('ix_approvals_kind_status').on(t.kind, t.status, t.createdAt),
]);

/** The first admin (ADR-004 §3, RC-021): one permanent row, so its invite is minted once ever. */
export const bootstrap = radcoreTable('bootstrap', {
  key: text().primaryKey(),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'restrict' }),
}, (t) => [
  check('ck_bootstrap_key', sql`${t.key} = 'first_admin'`),
  uniqueIndex('ux_bootstrap_user_id').on(t.userId),
]);

/** Files people upload (RAD-43, ADR-004 §2, RC-096, RC-191), the bytes in S3 under `store_key`. `checking`: a job
 * checks it in S3, outside any request's transaction (ADR-001 §8). Only a ready file downloads. Kept permanently (D-12). */
export const files = radcoreTable('files', {
  id: id(),
  kind: text().notNull(),
  storeKey: text().notNull(),
  filename: boundedText({ max: 255 }).notNull(),
  contentType: text().notNull(),
  size: integer(),
  status: text().notNull().default('pending'),
}, (t) => [
  uniqueIndex('ux_files_store_key').on(t.storeKey),
  check('ck_files_kind', sql`${t.kind} in ('photo', 'resume', 'statement', 'import', 'item_picture', 'delivery_photo', 'delivery_note', 'purchase_bill', 'expense_bill', 'job_photo', 'job_signature', 'supplier_credit')`),
  check('ck_files_status', sql`${t.status} in ('pending', 'checking', 'ready', 'refused')`),
  check('ck_files_store_key', sql`${t.storeKey} ~ ('^' || ${t.kind} || '/[0-9a-f-]{36}$')`),
  check('ck_files_size', sql`(${t.status} <> 'ready' or ${t.size} is not null) and (${t.size} is null or ${t.size} > 0)`),
]);

/** Exports (RAD-47, ADR-002 Exports), seen only by `created_by`. Never cut short (RC-086): `too_large` instead. `kind`
 * names the list; `filter` is checked by its schema when the job runs; `format`: RAD-92. */
export const dataExports = radcoreTable('exports', {
  id: id(),
  kind: text().notNull(),
  filter: json().notNull(),
  status: text().notNull().default('queued'),
  rows: integer(),
  storeKey: text(),
  failure: text(),
  format: text().notNull().default('csv'),
}, (t) => [
  uniqueIndex('ux_exports_store_key').on(t.storeKey), check('ck_exports_format', sql`${t.format} in ('csv', 'xlsx')`),
  check('ck_exports_kind', sql`${t.kind} ~ '^(platform|hr|gst|ops|accounts|crm|stock|payroll|purchasing|sales|service)\\.[a-z][a-z0-9_-]*$'`),
  check('ck_exports_status', sql`${t.status} in ('queued', 'ready', 'failed')`),
  check('ck_exports_failure', sql`(${t.status} = 'failed') = (${t.failure} is not null)
    and (${t.failure} is null or ${t.failure} in ('too_large', 'failed'))`),
  check('ck_exports_ready', sql`(${t.status} = 'ready') = (${t.storeKey} is not null)
    and ((${t.status} = 'ready') = (${t.rows} is not null)) and (${t.rows} is null or ${t.rows} >= 0)`),
  check('ck_exports_store_key', sql`${t.storeKey} is null or ${t.storeKey} ~ '^export/[0-9a-f-]{36}$'`),
]);

/** Import runs (RAD-162; ADR-009 §14, ADR-001 §8b): a dry run or a commit of one step's file, filled by the job. */
export const importRuns = radcoreTable('import_runs', {
  id: id(),
  step: text().notNull(),
  fileId: uuid().notNull().references(() => files.id, { onDelete: 'restrict' }),
  commit: boolean().notNull(),
  status: text().notNull().default('queued'),
  sha256: text(),
  rows: integer(),
  problems: json().notNull().default([]),
}, (t) => [
  index('ix_import_runs_step').on(t.step, t.status), index('ix_import_runs_file').on(t.fileId),
  check('ck_import_runs_step', sql`${t.step} ~ '^(platform|hr|gst|ops|accounts|crm|stock|payroll|purchasing|sales|service)\\.[a-z][a-z0-9_-]*$'`),
  check('ck_import_runs_status', sql`${t.status} in ('queued', 'checked', 'refused', 'committed')`),
  // A CHECK passes on null, so each is tested for it.
  check('ck_import_runs_done', sql`${t.status} not in ('checked', 'committed')
    or (${t.sha256} is not null and ${t.sha256} ~ '^[0-9a-f]{64}$' and ${t.rows} is not null and ${t.rows} >= 0)`),
]);

/** Number series (RAD-87, ADR-006 §3): a trigger moves `last` up by exactly one and keeps the prefix. A row made ahead
 * with `last` 0 holds a prefix change for its year (RAD-132). Machinery (ADR-005 §7c). */
export const numberCounters = radcoreTable('number_counters', {
  series: text().notNull(), financialYear: text().notNull(), prefix: text().notNull(), last: integer().notNull().default(1),
}, (t) => [primaryKey({ name: 'pk_number_counters', columns: [t.series, t.financialYear] })]);

/** The series that may jump forward (ADR-011 §3): written only by migrations, with the prefix a jump's first row takes.
 * radcore.set_series_next refuses any other series. Audited. */
export const settableSeries = radcoreTable('settable_series', {
  series: text().primaryKey(), prefix: text().notNull(),
});

/** A forward jump of a series that never resets (ADR-011 §3): written only by radcore.set_series_next, in the same
 * transaction as the jump. Audited, with why. */
export const seriesJumps = radcoreTable('series_jumps', {
  id: id(), series: text().notNull(), fromNumber: integer().notNull(), toNumber: integer().notNull(),
  reason: boundedText({ max: 500 }).notNull(),
}, (t) => [
  index('ix_series_jumps_series').on(t.series, t.fromNumber),
  check('ck_series_jumps_forward', sql`${t.toNumber} > ${t.fromNumber}`),
]);

/** A series' prefix history (RAD-132, ADR-006 §3, ADR-001 §8c): a year's first number takes the latest row on or before
 * it, else the declared prefix (the counter's insert trigger). */
export const seriesPrefixes = radcoreTable('series_prefixes', {
  series: text().notNull(), fromYear: text().notNull(), prefix: text().notNull(),
}, (t) => [
  primaryKey({ name: 'pk_series_prefixes', columns: [t.series, t.fromYear] }),
  check('ck_series_prefixes_from_year', sql`${t.fromYear} ~ '^[0-9]{4}-[0-9]{2}$'`),
  check('ck_series_prefixes_prefix', sql`${t.prefix} ~ '^[A-Z0-9]{1,4}$'`),
]);

/** Why a change was made (RAD-36, ADR-005 §7c): audit rows carry its id, never the text. Written only through
 * radcore.record_change_reason. */
export const changeReasons = radcoreTable('change_reasons', {
  id: id(),
  reason: boundedText({ max: 500 }).notNull(),
});

/** Public links (RAD-41, ADR-001 §6a, RC-047): one `action` on one record until it expires or is revoked. Only the
 * token's SHA-256 is stored; everything else names the link by id (`link:<id>`). `uses_left` null: any number. */
export const publicLinks = radcoreTable('public_links', {
  id: id(),
  action: text().notNull(),
  // As access_log names it (the architect on RAD-41).
  recordTable: text().notNull(),
  recordId: uuid().notNull(),
  tokenHash: text().notNull(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  usesLeft: integer(),
  revokedAt: timestamp({ withTimezone: true }),
  revokedBy: text(),
}, (t) => [
  check('ck_public_links_action', sql`${t.action} ~ '^(platform|hr|gst|ops|accounts|crm|stock|payroll|purchasing|sales|service)\.[a-z][a-z0-9_]*$'`),
  check('ck_public_links_token_hash', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
  check('ck_public_links_record_table', sql`${t.recordTable} ~ '^[a-z][a-z0-9_]*$' and to_regclass('radcore.' || ${t.recordTable}) is not null`),
  check('ck_public_links_uses_left', sql`${t.usesLeft} is null or ${t.usesLeft} >= 0`),
  check('ck_public_links_revoked', sql`(${t.revokedAt} is null) = (${t.revokedBy} is null)`),
  uniqueIndex('ux_public_links_token_hash').on(t.tokenHash),
  index('ix_public_links_action_record_id').on(t.action, t.recordId),
]);

/** In-app notifications (M3-17, RAD-121, RC-142): references, never copies; the text is built and masked for the viewer
 * when it's read (M6-16). `at` is text for the page key. Machinery (ADR-005 §7c). */
export const notifications = radcoreTable('notifications', {
  id: id(),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'restrict' }),
  kind: text().notNull(),
  recordTable: text().notNull(),
  recordId: uuid().notNull(),
  at: timestamp({ withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  readAt: timestamp({ withTimezone: true }),
}, (t) => [
  check('ck_notifications_kind', sql`${t.kind} ~ '^(platform|hr|gst|ops|accounts|crm|stock|payroll|purchasing|sales|service)\.[a-z][a-z0-9_]*$'`),
  check('ck_notifications_record_table', sql`${t.recordTable} ~ '^[a-z][a-z0-9_]*$' and to_regclass('radcore.' || ${t.recordTable}) is not null`),
  index('ix_notifications_user_at').on(t.userId, t.at, t.id),
  index('ix_notifications_unread').on(t.userId).where(isNull(t.readAt)),
]);

/** A phone or browser a person turned push alerts on for (RAD-182): its push-service address and the keys a message to
 * it is encrypted with (RFC 8291). Theirs alone, under /me. The endpoint is unique, so a device changing hands moves. */
export const pushSubscriptions = radcoreTable('push_subscriptions', {
  id: id(),
  userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
  endpoint: text().notNull(),
  p256dh: text().notNull(),
  auth: text().notNull(),
}, (t) => [
  uniqueIndex('ux_push_subscriptions_endpoint').on(t.endpoint),
  index('ix_push_subscriptions_user').on(t.userId),
  check('ck_push_subscriptions_endpoint', sql`${t.endpoint} ~ '^https://[^/]+/' and char_length(${t.endpoint}) <= 2000`),
  check('ck_push_subscriptions_keys', sql`${t.p256dh} ~ '^[A-Za-z0-9_-]{87}$' and ${t.auth} ~ '^[A-Za-z0-9_-]{22}$'`),
]);

/** Who asked WhatsApp to stop (RAD-198, ADR-013 §1; RC-068): one row per number in E.164, kept for good. `opted_out_at` is
 * null once the customer's own START has switched messages back on. Only the inbound job writes it; staff can't. */
export const messageOptouts = radcoreTable('message_optouts', {
  id: id(),
  phone: text().notNull(),
  // The time of the latest STOP or START message: an older word, arriving late, is ignored. The key is an id, not the
  // number, so the audit trail never holds the number as a record id.
  wordAt: timestamp({ withTimezone: true }).notNull(),
  optedOutAt: timestamp({ withTimezone: true }),
}, (t) => [
  uniqueIndex('ux_message_optouts_phone').on(t.phone),
  check('ck_message_optouts_phone', sql`${t.phone} ~ '^\\+[1-9][0-9]{6,14}$'`),
]);
