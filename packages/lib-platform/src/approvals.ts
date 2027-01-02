// Maker-checker (RAD-38, RC-037): the one approval rule every module uses. The engine knows no module (ADR-001 §8b):
// each kind supplies its ApprovalSpec, saying what version of the record is approved and what a decision does.
//   request ─► the record's version, hashed ─► a pending row (an older pending request for it is superseded)
//   decide  ─► the record, locked and within the approver's scope (else not_found) ─► lock the request ─► still pending
//           ─► not the requester, and no change by them to the record or its parts since its last approval (audit log),
//              unless they are the built-in Owner and the kind isn't alwaysTwo (D-041)
//           ─► the approver's account predates the request
//           ─► approve only: the record still hashes to the requested version, and the approver's screen saw it
//           ─► the module's approved() or rejected() ─► record the decision (only while still pending), same transaction
import { createHash } from 'node:crypto';
import { approvals, auditLog, platformTx, users } from '@radcore/db/platform';
import { indiaDate } from '@radcore/lib-common';
import { and, asc, desc, eq, gt, inArray, isNull, like, or, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { ApprovalAbout, approvalContracts } from './approval-contracts.ts';
import { principalId, type Ctx } from './ctx.ts';
import { AppError } from './errors.ts';
import { principalsOf } from './principals.ts';
import { defineRoute, type Route } from './route.ts';

/** A version is plain JSON: what the approver's screen shows, and what's hashed. */
export type ApprovalVersion = z.output<ReturnType<typeof z.json>>;

/** What a module gives the engine for one kind of approval (`purchase-order`, `stock-adjustment`, ...). */
export type ApprovalSpec<V extends ApprovalVersion = ApprovalVersion> = {
  /** Lower-case words joined by hyphens, the same as its approvalContracts' kind. */
  readonly kind: string;
  /** The record's own table (`purchase_orders`), audited, keyed by the record's id. */
  readonly table: string;
  /** Its part tables, each attached with `owner =>` and `owner_table =>`, so their audit rows carry the record's id and
   * a write to one locks the record first. A change to a part is a change to the record (ADR-001 §8b). */
  readonly parts?: readonly string[];
  /**
   * Exactly what the approver approves, as plain JSON (money and quantities as strings); `forUpdate` locks the record.
   * Null when there's no such record or it's outside the principal's scope (M1-17): not_found, and left off the list.
   * shortcut: record scope arrives with RAD-35's ctx.can; until then a module's version() finds any record, and
   * RAD-35 adds the test that an out-of-scope approver gets 404.
   */
  version(ctx: Ctx, recordId: string, options: { forUpdate: boolean }): Promise<V | null>;
  /**
   * Locks taken before the record, for a spec whose approved() posts: the period lock, in ADR-006 §1's order (the
   * architect on RAD-114). It refuses nothing: it runs for a reject too, before version()'s scope check (the auditor on #275).
   */
  lockFirst?(ctx: Ctx, recordId: string): Promise<void>;
  /**
   * A write to the record's own table that makes none of its figures (a reopen), so whoever did it may still approve the
   * re-run. Given a row's changed columns; parts are never excused.
   */
  notAChange?(changed: Record<string, unknown>): boolean;
  /**
   * What each listed record is about, read once for the whole list with the versions it already worked out (RAD-272). Only
   * for a reader who may read that record: one left out reads `about: null`. It refuses nothing.
   */
  about?(ctx: Ctx, rows: readonly { recordId: string; version: V }[]): Promise<ReadonlyMap<string, ApprovalAbout>>;
  /** Refuses a viewer or decider who can't see what's approved (RAD-232: a PO's amounts need `cost:read`); runs before the view and the decision. */
  guard?(ctx: Ctx): void;
  /** The key that decides this kind, from its contracts: defineApproval sets it, never a module. */
  readonly decides?: string;
  /** Two people even from the Owner (D-041): pay and closed books. */
  readonly alwaysTwo?: boolean;
  /** What this viewer is sent of a version, where part of it needs a permission of its own. The stored version and its
   * hash stay the whole one, the same for every viewer (ADR-007 §9). */
  shown?(ctx: Ctx, version: V): ApprovalVersion;
  /** The record takes effect, in the approval's transaction. */
  approved(ctx: Ctx, recordId: string): Promise<void>;
  /** The record goes back to its maker, in the rejection's transaction. Left out, a rejection changes nothing on the record. */
  rejected?(ctx: Ctx, recordId: string, reason: string): Promise<void>;
};

/** The SHA-256 of a version as JSON with every object's keys sorted, so the same figures always hash the same. */
export function versionHash(version: ApprovalVersion): string {
  const sorted = JSON.stringify(version, (_key, value: unknown) => typeof value === 'object' && value !== null
    && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : value);
  return createHash('sha256').update(sorted).digest('hex');
}

const notFound = () => new AppError('not_found', 'Not found');
const notPending = () => new AppError('not_pending', 'This request was already decided, or a newer one replaced it');

const NOTHING: ApprovalAbout = { name: null, ref: null, date: null, amount: null, why: [], note: null };

/** Of `owned` records, those whose owner this reader `may` read, which respects an own scope (RAD-272). The caller says
 * `ctx.can` itself, where E7 sees it beside the read. */
export const readableIds = (owned: readonly { id: string; owner: string }[], may: (owner: string) => boolean): ReadonlySet<string> =>
  new Set(owned.filter((o) => may(o.owner)).map((o) => o.id));

/** A spec's `about`: what `of` says for each row in `readable` (true: every row), the rest left unsaid. */
export const aboutEach = <V>(rows: readonly { recordId: string; version: V }[], readable: true | ReadonlySet<string>,
  of: (version: V, recordId: string) => Partial<ApprovalAbout>): ReadonlyMap<string, ApprovalAbout> =>
  new Map(rows.filter((r) => readable === true || readable.has(r.recordId)).map((r) => [r.recordId, { ...NOTHING, ...of(r.version, r.recordId) }]));

/** Asks for a second person's approval of the record as it is now, superseding a pending request for it. */
export async function requestApproval<V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, recordId: string,
): Promise<{ id: string; versionHash: string }> {
  const version = await spec.version(ctx, recordId, { forUpdate: true });
  if (version === null) throw notFound();
  const hash = versionHash(version);
  await withdrawPending(ctx, spec, recordId);
  const [row] = await platformTx(ctx).insert(approvals)
    .values({ kind: spec.kind, recordId, versionDigest: hash, requestedBy: principalId(ctx.principal) }).returning({ id: approvals.id });
  if (row === undefined) throw new Error('the approval request was not stored');
  return { id: row.id, versionHash: hash };
}

/**
 * Closes the record's pending request as superseded: a new request replaces it, or its maker throws the draft away
 * (the architect on RAD-114). Its decision then answers not_pending. The caller holds the record's lock.
 */
export async function withdrawPending(ctx: Ctx, spec: Pick<ApprovalSpec, 'kind'>, recordId: string): Promise<void> {
  await platformTx(ctx).update(approvals).set({ status: 'superseded', decidedAt: new Date() })
    .where(and(eq(approvals.kind, spec.kind), eq(approvals.recordId, recordId), isNull(approvals.decidedAt)));
}

type Status = 'pending' | 'approved' | 'rejected' | 'superseded';

/**
 * The principal as this request's decider: what version() may reach by an edit or read key, the deciding key must reach
 * too, so one held over one's own records only queues, opens and rejects nobody else's. Whoever asked keeps theirs.
 */
function asDecider(ctx: Ctx, { decides }: Pick<ApprovalSpec, 'decides'>, requestedBy: string): Ctx {
  if (decides === undefined || requestedBy === principalId(ctx.principal)) return ctx;
  return { ...ctx, can: (key, record) => ctx.can(key, record) && (record === undefined || ctx.can(decides, record)),
    see: (key, record) => { ctx.see(key, record); ctx.see(decides, record); } };
}

/** A record's version, or why it can't be worked out now (no GST rate, its delivery already invoiced, say). Such a request
 * stays queued and can only be rejected; a read never fails on it. A spec raises these only after its scope check. */
async function versionOrWhy<V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, recordId: string, forUpdate = false): Promise<V | null | AppError> {
  try {
    return await spec.version(ctx, recordId, { forUpdate });
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
}

/** What the queue and the request's page say of one that can't be worked out. */
const blockedWords = (e: AppError) => (e.code === 'no_gst_rate' || e.code === 'company_profile_incomplete' ? `GST can’t be worked out: ${e.message}` : e.message);

/** The oldest pending requests of a kind whose records are within the principal's scope (version() isn't null). */
async function pendingInScope<V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, limit?: number) {
  const q = platformTx(ctx).select({ id: approvals.id, recordId: approvals.recordId,
    requestedBy: approvals.requestedBy, requestedAt: approvals.createdAt })
    .from(approvals).where(and(eq(approvals.kind, spec.kind), isNull(approvals.decidedAt)))
    .orderBy(asc(approvals.createdAt), asc(approvals.id));
  const rows = await (limit === undefined ? q : q.limit(limit));
  const inScope: ((typeof rows)[number] & { version: V | AppError })[] = [];
  for (const r of rows) {
    const version = await versionOrWhy(asDecider(ctx, spec, r.requestedBy), spec, r.recordId);
    if (version !== null) inScope.push({ ...r, version });
  }
  return inScope;
}

/** The oldest `limit` pending requests in the principal's scope. */
export async function listPendingApprovals<V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, { limit }: { limit: number }) {
  // shortcut: the oldest `limit` pending requests and no next page. An approval queue is short; a cursor joins when one
  // outgrows a page (created_at's microseconds need the lists helpers' text key).
  const inScope = await pendingInScope(ctx, spec, limit);
  const principal = await principalsOf(ctx, inScope.map((r) => r.requestedBy));
  const worked = inScope.flatMap((r) => (r.version instanceof AppError ? [] : [{ ...r, version: r.version }]));
  const about = worked.length === 0 ? undefined : await spec.about?.(ctx, worked);
  return { items: inScope.map((r) => ({ id: r.id, recordId: r.recordId, requestedBy: principal(r.requestedBy), requestedAt: r.requestedAt.toISOString(),
    about: about?.get(r.recordId) ?? null, blocked: r.version instanceof AppError ? blockedWords(r.version) : null })), next: null };
}

/** How many requests the queue holds in the principal's scope: listPending's rows, all of them (RAD-194).
 * shortcut: one version() read per pending row, as listPending does; fine for a queue of tens, count in SQL once a queue passes a few hundred. */
const countPendingApprovals = async <V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>) =>
  ({ pending: (await pendingInScope(ctx, spec)).length });

async function recordsWhere(ctx: Ctx, kind: string, which: SQL, recordIds: readonly string[]): Promise<ReadonlySet<string>> {
  if (recordIds.length === 0) return new Set();
  const rows = await platformTx(ctx).select({ recordId: approvals.recordId }).from(approvals)
    .where(and(eq(approvals.kind, kind), which, inArray(approvals.recordId, [...recordIds])));
  return new Set(rows.map((r) => r.recordId));
}

/** Which of these records have a request still waiting for a decision. */
export const awaitingApproval = <V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, recordIds: readonly string[]) =>
  recordsWhere(ctx, spec.kind, isNull(approvals.decidedAt), recordIds);

/** Whether the record's waiting request can still be approved: once the record is edited it can't (version_changed), and
 * its maker asks again. True too for a reader who can't see the record's version, who can't ask either. False where the
 * version can't be worked out now (no GST rate, say): it can't be approved, and the record's read still opens. */
export async function awaitingAsIs<V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, recordId: string): Promise<boolean> {
  const [pending] = await platformTx(ctx).select({ hash: approvals.versionDigest }).from(approvals)
    .where(and(eq(approvals.kind, spec.kind), eq(approvals.recordId, recordId), isNull(approvals.decidedAt)));
  if (pending === undefined) return false;
  const version = await versionOrWhy(ctx, spec, recordId);
  return version === null || (!(version instanceof AppError) && versionHash(version) === pending.hash);
}

/** Why a record's latest request of this kind was turned down, and when: null where there is none, or the latest is waiting,
 * approved or superseded (a new request replaces the refusal). */
export async function rejectionOf<V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, recordId: string) {
  const [latest] = await platformTx(ctx).select({ status: approvals.status, reason: approvals.reason, decidedAt: approvals.decidedAt }).from(approvals)
    .where(and(eq(approvals.kind, spec.kind), eq(approvals.recordId, recordId))).orderBy(desc(approvals.createdAt)).limit(1);
  return latest?.status === 'rejected' && latest.decidedAt !== null ? { reason: latest.reason, at: latest.decidedAt.toISOString() } : null;
}

/** The day, in India, a record's latest request of this kind was made, if that one was approved: null otherwise. */
export async function approvedAskedOn<V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, recordId: string): Promise<string | null> {
  const [latest] = await platformTx(ctx).select({ status: approvals.status, createdAt: approvals.createdAt }).from(approvals)
    .where(and(eq(approvals.kind, spec.kind), eq(approvals.recordId, recordId))).orderBy(desc(approvals.createdAt)).limit(1);
  return latest?.status === 'approved' ? indiaDate(latest.createdAt) : null;
}

/** A request with the record as it is now: `changed` when it no longer hashes to the version requested. */
export async function showApproval<V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, id: string) {
  spec.guard?.(ctx);
  const [request] = await platformTx(ctx).select({ id: approvals.id, recordId: approvals.recordId, status: approvals.status,
    versionHash: approvals.versionDigest, requestedBy: approvals.requestedBy, requestedAt: approvals.createdAt,
    decidedBy: approvals.decidedBy, decidedAt: approvals.decidedAt, reason: approvals.reason })
    .from(approvals).where(and(eq(approvals.id, id), eq(approvals.kind, spec.kind)));
  if (request === undefined) throw notFound();
  const read = await versionOrWhy(asDecider(ctx, spec, request.requestedBy), spec, request.recordId);
  if (read === null) throw notFound();
  const blocked = read instanceof AppError ? blockedWords(read) : null;
  const version = read instanceof AppError ? null : read;
  const current = versionHash(version);
  const principal = await principalsOf(ctx, [request.requestedBy, request.decidedBy ?? '']);
  // The table's CHECK holds status to these four.
  return { ...request, status: request.status as Status, requestedBy: principal(request.requestedBy),
    decidedBy: request.decidedBy === null ? null : principal(request.decidedBy), requestedAt: request.requestedAt.toISOString(),
    decidedAt: request.decidedAt?.toISOString() ?? null, version: version === null ? null : spec.shown?.(ctx, version) ?? version, currentHash: current, changed: version !== null && current !== request.versionHash, blocked };
}

export type Decision =
  | { decision: 'approve'; versionHash: string }
  | { decision: 'reject'; reason: string };

/**
 * A second person's decision on a pending request (RC-037). `approver_too_new` when the approver's account was made
 * after the request, so a requester can't invite someone new to approve their own.
 */
export async function decideApproval<V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, id: string, input: Decision,
): Promise<{ status: 'approved' | 'rejected' }> {
  // Only a person decides: a job, a webhook or a link never approves anything.
  if (ctx.principal.kind !== 'user') throw new AppError('forbidden', 'Only a person can decide an approval');
  spec.guard?.(ctx);
  const me = principalId(ctx.principal);
  const tx = platformTx(ctx);
  const [found] = await tx.select({ recordId: approvals.recordId, decidedAt: approvals.decidedAt, requestedBy: approvals.requestedBy }).from(approvals)
    .where(and(eq(approvals.id, id), eq(approvals.kind, spec.kind)));
  if (found === undefined) throw notFound();
  // lockFirst (the period: ADR-006 §1), the record, then the request: requestApproval locks record and request in the
  // same order, so a request and a decision at once never deadlock (auditor).
  await spec.lockFirst?.(ctx, found.recordId);
  // Where it can't be worked out, the record is still locked, and the request can only be rejected.
  const seen = asDecider(ctx, spec, found.requestedBy);
  const version = await versionOrWhy(seen, spec, found.recordId, true);
  if (version instanceof AppError && input.decision === 'approve') throw version;
  // A request closed with its record (a draft thrown away, withdrawPending) is not pending, not missing.
  if (version === null) throw found.decidedAt === null ? notFound() : notPending();
  // The request locked too, so two people deciding at once are taken one after the other: the second finds it decided.
  const [request] = await tx.select({ recordId: approvals.recordId, versionHash: approvals.versionDigest,
    requestedBy: approvals.requestedBy, requestedAt: approvals.createdAt, decidedAt: approvals.decidedAt })
    .from(approvals).where(eq(approvals.id, id)).for('update');
  if (request === undefined) throw notFound();
  if (request.decidedAt !== null) throw notPending();
  const [account] = await tx.select({ createdAt: users.createdAt, role: users.role, roleSince: users.roleSince })
    .from(users).where(eq(users.id, ctx.principal.userId));
  if (request.requestedBy === me || (await makersSinceApproval(ctx, spec, request.recordId)).includes(me)) {
    // D-041: the built-in Owner may decide their own, having held the role since before it was asked. A role, not a
    // permission: an admin holds every permission.
    const owner = account?.role === 'owner' && (account.roleSince ?? account.createdAt) < request.requestedAt;
    if (!owner || spec.alwaysTwo === true) throw new AppError('own_request', 'You asked for this or changed it, so someone else must decide it');
  }
  if (account === undefined || account.createdAt >= request.requestedAt) {
    throw new AppError('approver_too_new', 'Your account was made after this request, so you can\'t decide it');
  }
  if (input.decision === 'approve' && !(version instanceof AppError) && (versionHash(version) !== request.versionHash || input.versionHash !== request.versionHash)) {
    throw new AppError('version_changed', 'This changed since it was sent for approval. Ask for approval again');
  }
  const status = input.decision === 'approve' ? 'approved' : 'rejected';
  // The module's part first, then the status: the approval's audit row is then the transaction's last, so what
  // approved() wrote comes before it by audit_log.seq and never makes the approver a maker of the next approval.
  if (input.decision === 'approve') await spec.approved(ctx, request.recordId);
  else await spec.rejected?.(ctx, request.recordId, input.reason);
  // A decision never changes what is approved (ADR-001 §8b), which is why the maker read can leave its writes out.
  const after = version instanceof AppError ? null : await spec.version(seen, request.recordId, { forUpdate: false });
  if (!(version instanceof AppError) && (after === null || versionHash(after) !== versionHash(version))) {
    throw new Error(`approval ${spec.kind}: its ${status}() changed what is approved`);
  }
  // Only while still pending, so of two decisions at once only one is recorded; the other rolls back with its module part.
  const [decided] = await tx.update(approvals).set({ status, decidedBy: me, decidedAt: new Date(),
    ...(input.decision === 'reject' ? { reason: input.reason } : {}) })
    .where(and(eq(approvals.id, id), isNull(approvals.decidedAt))).returning({ id: approvals.id });
  if (decided === undefined) throw notPending();
  return { status };
}

/**
 * Every person who changed the record or its parts since its last approval (or ever), per the audit log (ADR-001 §8b).
 * "Since" is by audit_log.seq, taken at write time, not occurred_at: a save begun before the approval but written after
 * it still counts (auditor). Left over: a part written before the approval but committed after it (§8b's known limit).
 */
async function makersSinceApproval<V extends ApprovalVersion>(ctx: Ctx, spec: ApprovalSpec<V>, recordId: string): Promise<string[]> {
  const tx = platformTx(ctx);
  const decided = await tx.select({ id: approvals.id, status: approvals.status, by: approvals.decidedBy }).from(approvals)
    .where(and(eq(approvals.kind, spec.kind), eq(approvals.recordId, recordId), inArray(approvals.status, ['approved', 'rejected'])));
  // Each decision's own audit row (by the decider): its seq bounds "since", and its transaction (decider and time) marks
  // what approved() or rejected() wrote, which is the decision, not a change.
  const decisions = decided.length === 0 ? [] : await tx.select({ id: auditLog.recordId, by: auditLog.createdBy,
    at: auditLog.occurredAt, seq: auditLog.seq }).from(auditLog)
    .where(and(eq(auditLog.tableName, 'approvals'), inArray(auditLog.recordId, decided.map((d) => d.id))));
  const byDecider = decisions.filter((r) => decided.some((d) => d.id === r.id && d.by === r.by));
  const approvedIds = new Set(decided.filter((d) => d.status === 'approved').map((d) => d.id));
  const last = Math.max(0, ...byDecider.filter((r) => approvedIds.has(r.id)).map((r) => r.seq));
  const parts = spec.parts ?? [];
  const rows = await tx.select({ by: auditLog.createdBy, at: auditLog.occurredAt, table: auditLog.tableName, changed: auditLog.changed }).from(auditLog).where(and(
    last === 0 ? undefined : gt(auditLog.seq, last),
    like(auditLog.createdBy, 'user:%'),
    or(and(eq(auditLog.tableName, spec.table), eq(auditLog.recordId, recordId)),
      parts.length === 0 ? undefined : and(inArray(auditLog.tableName, [...parts]), eq(auditLog.ownerId, recordId)))));
  // A rejecter's rejected() write is no change of theirs (auditor): reject, fix and approve again by them must work.
  const inDecision = (r: { by: string; at: string }) => byDecider.some((d) => d.by === r.by && d.at === r.at);
  const excused = (r: { table: string; changed: unknown }) => r.table === spec.table && spec.notAChange?.(r.changed as Record<string, unknown>) === true;
  return [...new Set(rows.filter((r) => !inDecision(r) && !excused(r)).map((r) => r.by))];
}

type ApprovalContracts = ReturnType<typeof approvalContracts>;
const KIND_PATH = /^\/approvals\/([a-z][a-z0-9-]*)$/;

/** One kind's four routes (ADR-001 §8b); a route file spreads `...defineApproval(contracts, spec)`. */
export function defineApproval<V extends ApprovalVersion>(contracts: ApprovalContracts, module: ApprovalSpec<V>): readonly Route[] {
  const { perm } = contracts.decide; // always a key (approvalContracts); the route type also allows a public null
  if (perm === null) throw new TypeError(`approval ${module.kind}: its decision needs a permission`);
  const spec: ApprovalSpec<V> = { ...module, decides: perm };
  const kind = KIND_PATH.exec(contracts.listPending.path)?.[1];
  if (kind !== spec.kind) throw new TypeError(`approval ${spec.kind}: its contracts are for ${String(kind)}`);
  return Object.freeze([
    defineRoute(contracts.listPending, (ctx, input) => listPendingApprovals(ctx, spec, input)),
    defineRoute(contracts.countPending, (ctx) => countPendingApprovals(ctx, spec)),
    defineRoute(contracts.getApproval, (ctx, { id }) => showApproval(ctx, spec, id)),
    // The contract refuses an approval without the version seen, and a rejection without a reason.
    defineRoute(contracts.decide, (ctx, { id, decision, versionHash: seen, reason }) => decideApproval(ctx, spec, id,
      decision === 'approve' ? { decision, versionHash: seen ?? '' } : { decision, reason: reason ?? '' })),
  ]);
}
