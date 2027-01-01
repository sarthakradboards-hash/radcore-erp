// lib-platform's route contracts (ADR-001 §6, §7a): declared once, shared by the API and the web app. Like every
// contract file it imports only zod and lib-common (D5), so the browser can load it.
import {
  dateString, emailString, idString, listInput, listOf, momentString, pii, piiRecord, principalOut, readByPost, reason,
  searchText, sessionContract, sortInput,
} from '@radcore/lib-common';
import { z } from 'zod';
export {
  downloadExport, EXPORT_MAX_ROWS, exportContract, getExport, mastersExport, workbookContract, type ExportContract,
  type WorkbookContract,
} from './export/contract.ts';
export { importContract, importProblem, type ImportContract } from './import/contract.ts';
import { FILE_KINDS, fileKeys, type FileKind } from './files/kinds.ts';

/** Permission keys, sorted and without duplicates, so the client can compare two answers as they are. */
const permissionKeys = z.array(z.string().regex(/^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/, 'Not a permission key')).max(500).refine((keys) => keys.every((k, i) => i === 0 || (keys[i - 1] ?? '') < k),
  { error: 'Permission keys are sorted and appear once each' });

/** GET /me (RAD-34; RAD-50, RAD-52, RAD-55): who is signed in, what they may do, and when their session ends. No session
 * answers 401 `signed_out`, never a redirect. No roles, email or phone: every screen fetches this. */
// session:read is held by every role: any signed-in person may read their own session.
export const getMe = sessionContract('GET', '/me', 'session:read', {
  input: z.object({}),
  output: z.object({
    user: z.object({ id: idString(), displayName: z.string(), roleName: z.string(),
      owner: z.literal(true).optional() }), // roleName: shown in the profile menu; owner: the built-in Owner (D-089)
    permissions: permissionKeys, // the person's keys now, such as "sales:write"
    session: z.object({
      idleExpiresAt: momentString(), // moves forward on activity
      absoluteExpiresAt: momentString(), // never moves
    }),
    secondFactor: z.enum(['not_required', 'enrolled', 'enrolment_required']), // D-19 (widened 10 Nov): admin, owner, accounts and HR
  }),
});

export * from './contract/sign-in.ts';
export * from './contract/notifications.ts';
export * from './contract/push.ts';
export * from './contract/client-errors.ts';
export * from './contract/settings.ts';
export * from './contract/print.ts';
export * from './contract/integrations.ts';
export * from './contract/messages.ts';


// The admin routes (RAD-57's screens): users:*, roles:* and audit:read. The server decides every self-escalation rule
// (M1-18) and says so in flags (`self`, `grantable`, `editable`) and named refusals. Every change that removes access
// or power takes a typed reason, kept in its audit row.
const roleKey = () => z.string().regex(/^[a-z][a-z_]{1,31}$/, 'Not a role');
const userStatus = z.enum(['invited', 'active', 'disabled']); // the users table's own check

/** People, any status. `self` marks the caller's own row: no role change or deactivate there. The address is masked
 * without pii:read, and each one shown is logged as a look at the person (RAD-103); without it, search matches names
 * only and the address sort is refused (`needs_pii_read`). */
export const listUsers = sessionContract('GET', '/admin/users', 'users:read', {
  input: listInput(z.strictObject({ status: userStatus.optional(), role: roleKey().optional() }),
    sortInput(['displayName', 'email', 'lastSignInAt'])),
  output: listOf(piiRecord('users', z.object({
    id: idString(), displayName: z.string(), email: pii(), status: userStatus, role: roleKey(),
    lastSignInAt: momentString().nullable(), secondFactor: z.enum(['not_required', 'enrolled', 'enrolment_required']), // D-19, as getMe
    self: z.boolean(),
  }))),
});

/** POST /admin/users/find (users:read), a read: listUsers with a search by name or email, in the body, not the address (RAD-236). */
export const findUsers = readByPost(listUsers, '/admin/users/find', { search: searchText().optional() });

/** Sends an invite link (the worker emails it); the person sets their own password (M1-14). The answer holds no
 * token or link. role_not_grantable: only the owner or an admin grants admin (M1-18, D-096). */
export const inviteUser = sessionContract('POST', '/admin/users', 'users:write', {
  input: z.object({ email: emailString(), displayName: z.string().trim().min(1, 'Enter a name').max(120), role: roleKey() }),
  output: z.object({ id: idString() }), errors: ['email_taken', 'role_not_grantable'],
});

/** A new link for an invited person; the old one stops working. */
export const resendInvite = sessionContract('POST', '/admin/users/:id/invite', 'users:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['not_invited', 'role_not_grantable'],
});

/** Ends that person's sessions (M1-16). Nobody changes their own role (M1-18). */
export const setUserRole = sessionContract('PUT', '/admin/users/:id/role', 'users:write', {
  input: z.object({ id: idString(), role: roleKey(), reason: reason() }),
  output: z.object({ sessionsEnded: z.number().int().nonnegative() }),
  errors: ['own_account', 'role_not_grantable', 'last_admin'],
});

/** Disabled: every session ends and open invite and reset links stop working. role_not_grantable: only the owner
 * or an admin deactivates an admin. */
export const deactivateUser = sessionContract('POST', '/admin/users/:id/deactivate', 'users:write', {
  input: z.object({ id: idString(), reason: reason() }),
  output: z.object({ sessionsEnded: z.number().int().nonnegative() }),
  errors: ['own_account', 'last_admin', 'already_disabled', 'role_not_grantable'],
});

/** Back to active, or to invited if no password was ever set. role_not_grantable: only the owner or
 * an admin reactivates an admin (RC-033). */
export const reactivateUser = sessionContract('POST', '/admin/users/:id/reactivate', 'users:write', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({ status: userStatus }),
  errors: ['not_disabled', 'role_not_grantable'],
});

/** The roles, unpaged. `grantable`: may the caller give this role to someone. */
export const listRoles = sessionContract('GET', '/admin/roles', 'roles:read', { input: z.object({}),
  output: z.object({ roles: z.array(z.object({
    key: roleKey(), name: z.string(), description: z.string(), userCount: z.number().int().nonnegative(),
    secondFactorRequired: z.boolean(), grantable: z.boolean(),
    builtIn: z.boolean(), // one of the plan's roles: reset to its template, never deleted (RAD-83)
  })) }),
});

/** The whole matrix. A role is `editable: false` when it is admin (it holds every permission) or the caller's own
 * role; `version` changes on every matrix write, so two admins can't overwrite each other. */
export const getPermissionMatrix = sessionContract('GET', '/admin/permissions', 'roles:read', { input: z.object({}),
  output: z.object({
    version: z.string(),
    permissions: z.array(z.object({ key: z.string(), module: z.string(), label: z.string() })),
    roles: z.array(z.object({ key: roleKey(), name: z.string(), editable: z.boolean(), grants: permissionKeys })),
  }),
});

/** Replaces one role's grants. It applies at once in every process (RC-095) and is audited with its reason.
 * permission_not_held: nobody grants a key they don't hold themselves. basics_required: no role loses the signed-in
 * basics (session:read). permission_not_for_role: a key kept for named roles (D-20: pay, admin and owner only). */
export const setRolePermissions = sessionContract('PUT', '/admin/roles/:key/permissions', 'roles:write', {
  input: z.object({ key: roleKey(), grants: permissionKeys, version: z.string(), reason: reason() }),
  output: z.object({ version: z.string() }),
  errors: ['role_not_editable', 'matrix_changed', 'unknown_permission', 'permission_not_held', 'basics_required',
    'permission_not_for_role'],
});

// Custom roles (RAD-83, decided 14 Nov): admin and owner make their own, and the plan's roles are editable templates.
const roleName = () => z.string().trim().min(1, 'Name the role').max(60);
const roleDescription = () => z.string().trim().max(500);

/** A new role: blank (the signed-in basics only) or a copy of `copyFrom`'s grants and scopes, never its people. Its key
 * comes from its name and never changes. A copy can't carry a key the caller doesn't hold (permission_not_held); a key
 * kept for named roles (D-20) is left out and named in `droppedKeys`, never silently (the architect on RAD-83).
 * name_taken ignores case and spacing. */
export const createRole = sessionContract('POST', '/admin/roles', 'roles:write', {
  input: z.object({ name: roleName(), description: roleDescription(), copyFrom: roleKey().optional(), reason: reason() }),
  output: z.object({ key: roleKey(), droppedKeys: permissionKeys }),
  errors: ['name_taken', 'permission_not_held'],
});

/** A role's name or description; a built-in role keeps its key. Not the admin role, nor the caller's own, nor one
 * holding a key the caller doesn't (permission_not_held). */
export const updateRole = sessionContract('PATCH', '/admin/roles/:key', 'roles:write', {
  input: z.object({ key: roleKey(), name: roleName().optional(), description: roleDescription().optional(), reason: reason() }),
  output: z.object({}), errors: ['role_not_editable', 'name_taken', 'permission_not_held'],
});

/** A custom role nobody holds, and holding no key the caller doesn't (permission_not_held). role_in_use while anyone
 * holds it, deactivated people included; a built-in role can't be. A
 * POST, not a DELETE: a DELETE's input travels in the URL, and the reason is the person's own words. */
export const deleteRole = sessionContract('POST', '/admin/roles/:key/delete', 'roles:write', {
  input: z.object({ key: roleKey(), reason: reason() }), output: z.object({}), errors: ['role_not_deletable', 'role_in_use', 'permission_not_held'],
});

/** A built-in role's grants back to its template, as one change, under setRolePermissions' rules (a key the caller
 * doesn't hold is neither given nor taken away). not_a_template: a custom role has none. */
export const resetRole = sessionContract('POST', '/admin/roles/:key/reset', 'roles:write', {
  input: z.object({ key: roleKey(), version: z.string(), reason: reason() }), output: z.object({ version: z.string() }),
  errors: ['not_a_template', 'role_not_editable', 'matrix_changed', 'permission_not_held', 'basics_required',
    'permission_not_for_role'],
});

/** Every live session, or one person's, newest activity first. No IP, as on listMySessions. */
export const listSessions = sessionContract('GET', '/admin/sessions', 'users:read', {
  input: listInput(z.object({ userId: idString().optional() })),
  output: listOf(z.object({
    id: idString(), user: z.object({ id: idString(), displayName: z.string() }),
    createdAt: momentString(), lastSeenAt: momentString(), idleExpiresAt: momentString(), absoluteExpiresAt: momentString(),
    device: z.string().max(80), current: z.boolean(),
  })),
});

/** Ends anyone's session (M1-16). Your own current one answers current_session: that's sign-out. */
export const endSession = sessionContract('DELETE', '/admin/sessions/:id', 'users:write', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['current_session'],
});

/** "Sign out everywhere" for one person, such as after a lost phone. Not your own account: use your sessions page. */
export const endUserSessions = sessionContract('POST', '/admin/users/:id/sessions/end', 'users:write', {
  input: z.object({ id: idString() }), output: z.object({ ended: z.number().int().nonnegative() }), errors: ['own_account'],
});

/** Removes a person's second factor and recovery codes, such as after a lost phone (M1-15), and ends their sessions.
 * A role that needs one (D-19) enrols again at the next sign-in. Not your own account. */
export const removeSecondFactor = sessionContract('POST', '/admin/users/:id/second-factor/remove', 'users:write', {
  input: z.object({ id: idString(), reason: reason() }), output: z.object({}), errors: ['own_account', 'no_second_factor'],
});

const auditOp = z.enum(['insert', 'update', 'delete']);
/** The widest range one audit or security-event read may ask for, both ends counted; past it, range_too_long. */
export const AUDIT_RANGE_MAX_DAYS = 92;
// Both ends required (unlike lib-common's dateRange), so a read always prunes to the months it names.
const auditRange = () => z.object({ from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: 'The start date is after the end date', path: ['to'] });
/** The audit trail (RAD-30 part 2), newest first, keyset on (occurred_at desc, seq desc): one save's rows share
 * occurred_at, and seq keeps them in the order written. Secret and personal-data columns are stored, and so arrive,
 * as "[redacted]" (the architect on RAD-30: references, not copies), so the screen never sees a raw personal value. */
export const listAuditTrail = sessionContract('GET', '/admin/audit', 'audit:read', { input: listInput(z.object({
    occurred: auditRange(),
    tableName: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'Choose a table from the list').optional(),
    recordId: z.string().max(64).optional(),
    principal: z.string().max(80).optional(), // a user id, "system:<name>" or a link id (ADR-001 §6a)
    op: auditOp.optional(),
    number: z.string().trim().min(1).max(64).optional(), // a document's exact number (RAD-277)
  })),
  output: listOf(z.object({
    id: idString(), occurredAt: momentString(), principal: principalOut,
    tableName: z.string(), recordId: z.string(), op: auditOp,
    // insert: new only; update: old and new for each changed column; delete: old only
    changed: z.record(z.string(), z.object({ old: z.json().optional(), new: z.json().optional() })),
    reason: z.string().nullable(), // why, as the admin typed it, when the change asked (RAD-36)
    ownerId: z.string().nullable(), // what a line belongs to
    // The kind of each id on the row, and its name or number only for a viewer who may open that kind (RAD-277). A role's
    // name is the exception: every audit:read viewer gets it, as the row already shows the role's key.
    refs: z.record(z.string(), z.object({ table: z.string(), label: z.string().nullable() })),
  })),
  errors: ['range_too_long'],
});

/** The audited tables, for the viewer's filter. */
export const listAuditedTables = sessionContract('GET', '/admin/audit/tables', 'audit:read', {
  input: z.object({}), output: z.object({ tables: z.array(z.string()) }),
});

/** The security events (RAD-31, RC-031). A new kind is a migration too: event_log's CHECK lists them. Kinds, and the
 * values of each detail's enums, are only ever added: the list parses every stored row with these schemas, so one
 * removed or renamed would fail the old pages that hold it (auditor-2 on #109). */
export const SECURITY_EVENT_KINDS = ['sign_in', 'sign_in_failed', 'password_changed', 'second_factor_changed', 'export',
  'download', 'session_ended'] as const;
const securityEventKind = z.enum(SECURITY_EVENT_KINDS);
// Each kind's detail: references only, never a typed email, password, code or token (M6-16; the architect on RAD-31).
// Each detail is strict, so nothing else can ride along, on the way in (recordSecurityEvent) or out (the list).
const eventUnion = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('sign_in'), detail: z.strictObject({}) }),
  z.object({ kind: z.literal('sign_in_failed'), detail: z.strictObject({
    reason: z.enum(['invalid_credentials', 'second_factor', 'account_locked', 'rate_limited']) }) }),
  z.object({ kind: z.literal('password_changed'), detail: z.strictObject({ how: z.enum(['change', 'reset', 'invite']) }) }),
  z.object({ kind: z.literal('second_factor_changed'), detail: z.strictObject({
    change: z.enum(['enrolled', 'removed', 'recovery_codes']) }) }),
  z.object({ kind: z.literal('export'), detail: z.strictObject({
    what: z.string().regex(/^[a-z][a-z0-9_.-]{0,62}$/, 'A list name, such as sales.invoices'),
    rows: z.number().int().nonnegative() }) }),
  z.object({ kind: z.literal('download'), detail: z.strictObject({ fileId: idString() }) }),
  // A session's start is sign_in; its end, one row per session, says why (RAD-34). Expiry ends one silently.
  z.object({ kind: z.literal('session_ended'), detail: z.strictObject({
    reason: z.enum(['sign_out', 'admin', 'password_changed', 'password_reset', 'role_changed', 'deactivated']) }) }),
]);
/** One security event as recorded: its kind and that kind's detail. Typed plainly, so lint's D7 walk stays small. */
export const securityEvent: z.ZodType<z.output<typeof eventUnion>, z.input<typeof eventUnion>> = eventUnion;

/** Security events (RAD-31's event_log), newest first on (occurred_at desc, seq desc), the audit viewer's second tab.
 * `principal` is the account the event concerns; with none, the system principal that acted (a job's export);
 * otherwise null, such as a failed sign-in that matched nobody. */
export const listSecurityEvents = sessionContract('GET', '/admin/security-events', 'audit:read', {
  input: listInput(z.object({ occurred: auditRange(), kind: securityEventKind.optional(), principal: idString().optional() })),
  output: listOf(z.object({
    id: idString(), occurredAt: momentString(), principal: principalOut.nullable(), device: z.string().max(80),
  }).and(securityEvent)),
  errors: ['range_too_long'],
});

export { approvalContracts } from './approval-contracts.ts';
/** A kind of uploaded file's routes (RAD-43, RC-096), under its own `<kind>_files:read` and `:write`. The browser uploads
 * straight to S3 (RC-191): startUpload gives a 5-minute presigned POST and the file's id (`pending`); confirmUpload makes
 * it `checking` while a job checks it in S3; downloadLink is a 60-second link to a `ready` file, recorded as a `download`
 * security event. Every answer, and the download itself, is `Cache-Control: no-store`. */
const fileContracts = <K extends FileKind>(kind: K) => {
  const types = [...FILE_KINDS[kind].types] as [string, ...string[]];
  const params = z.object({ id: idString() });
  const keys = fileKeys(kind);
  // A path is lower-case words and hyphens: item_picture's routes are under /files/item-picture.
  const at = `/files/${kind.replaceAll('_', '-')}`;
  return Object.freeze({
    startUpload: sessionContract('POST', at, keys.write, { input: z.object({
        // The name it's shown and downloaded under; never a path or a key.
        filename: z.string().trim().min(1, 'Name the file').max(255).regex(/^[^\p{Cc}]+$/u, 'Not a file name'),
        contentType: z.enum(types, { error: 'This kind of file isn\'t accepted here' }),
      }),
      output: z.object({ id: idString(), url: z.url(), fields: z.record(z.string(), z.string()) }),
    }),
    confirmUpload: sessionContract('POST', `${at}/:id/confirm`, keys.write, {
      input: params, output: z.object({ status: z.literal('checking') }), errors: ['not_pending'],
    }),
    // A POST in a write transaction: each link records a `download` security event (RC-031), which a read-only
    // transaction can't write. The browser sends a new Idempotency-Key per click.
    downloadLink: sessionContract('POST', `${at}/:id/download`, keys.read, {
      // The answer is a live presigned link: saved-once keeps the key but never the link (RC-132), so a repeated key
      // answers answer_not_kept and the browser asks again with a new one.
      storesAnswer: false,
      input: params, output: z.object({ url: z.url() }), errors: ['not_ready', 'upload_refused'],
    }),
  });
};
export const photoFiles = fileContracts('photo');
export const resumeFiles = fileContracts('resume');
export const statementFiles = fileContracts('statement');
export const importFiles = fileContracts('import');
/** A delivered booking's checklist photo and signed note (RAD-117), under the bookings keys. */
export const deliveryPhotoFiles = fileContracts('delivery_photo');
export const deliveryNoteFiles = fileContracts('delivery_note');
export const purchaseBillFiles = fileContracts('purchase_bill');
/** An expense's bill as it came (RAD-152), under the expenses keys. */
export const expenseBillFiles = fileContracts('expense_bill');
export const jobPhotoFiles = fileContracts('job_photo');
export const jobSignatureFiles = fileContracts('job_signature');
/** A supplier's credit note as it came (RAD-191), under the warranty claims key. */
export const supplierCreditFiles = fileContracts('supplier_credit');
/** Item pictures (RAD-89) upload and confirm with items:write; they have no download route, since they're seen through
 * the item's own answer, as inline view links (ADR-004 §2). */
const pictureRoutes = fileContracts('item_picture');
export const itemPictureFiles = Object.freeze({ startUpload: pictureRoutes.startUpload, confirmUpload: pictureRoutes.confirmUpload });

const fileDownloads = [photoFiles, resumeFiles, statementFiles, importFiles, deliveryPhotoFiles, deliveryNoteFiles,
  purchaseBillFiles, expenseBillFiles, jobPhotoFiles, jobSignatureFiles, supplierCreditFiles].map((f) => `POST ${f.downloadLink.path}`);

/** The routes that record security events, and which (RC-031's register, RAD-31). Each route's ticket proves its own
 * rows (RAD-32, RAD-33, RAD-34, RAD-35, RAD-36, RAD-43 and RAD-47 part 2). */
export const SECURITY_EVENT_ROUTES = {
  // A sign-in ends the session the browser already had (RAD-34), so each finishing step can write session_ended.
  'POST /sign-in': ['sign_in', 'sign_in_failed', 'session_ended'],
  'POST /sign-in/second-factor': ['sign_in', 'sign_in_failed', 'session_ended'],
  'POST /sign-in/second-factor/enrolment/confirm': ['second_factor_changed', 'sign_in', 'session_ended'],
  'POST /invites/accept': ['password_changed'],
  'POST /password-reset': ['password_changed', 'session_ended'],
  'POST /me/password': ['password_changed', 'session_ended'],
  'POST /sign-out': ['session_ended'],
  'DELETE /me/sessions/:id': ['session_ended'],
  'DELETE /admin/sessions/:id': ['session_ended'],
  'POST /admin/users/:id/sessions/end': ['session_ended'],
  'POST /me/second-factor/recovery-codes': ['second_factor_changed'],
  'POST /admin/users/:id/second-factor/remove': ['second_factor_changed', 'session_ended'],
  'PUT /admin/users/:id/role': ['session_ended'],
  'POST /admin/users/:id/deactivate': ['session_ended'],
  ...Object.fromEntries(fileDownloads.map((r) => [r, ['download'] as const])),
  'POST /exports/:id/download': ['download'],
} as const satisfies Record<string, readonly (typeof SECURITY_EVENT_KINDS)[number][]>;

/** ADR-001 §7a's fixed lists, as "METHOD /path". The generic handler accepts `idempotency: 'exempt'` and
 * `storesAnswer: false` only from these routes, and the permission manifest test (M1-19) fails on any other. */
export const KEY_EXEMPT_ROUTES = ['POST /sign-in', 'POST /sign-out', 'POST /sign-in/second-factor',
  'POST /sign-in/second-factor/enrolment/confirm'] as const;
export const ANSWER_NOT_STORED_ROUTES = ['POST /sign-in/second-factor/enrolment', 'POST /me/second-factor/recovery-codes',
  ...fileDownloads, 'POST /exports/:id/download', 'POST /sales/invoices/:id/links', 'POST /jobs/:id/links', 'POST /me/payslips/:id/links', 'POST /parties/:id/reminders',
  'POST /public/counter-forms', 'POST /l/counter-form/photo', 'POST /l/counter-form/signature',
  'POST /l/job/photo', 'POST /l/job/signature'] as const;
