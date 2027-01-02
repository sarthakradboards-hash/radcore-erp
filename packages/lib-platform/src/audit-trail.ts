// The audit trail (RAD-30 part 2, ADR-005 §7c): the audit trigger's rows, read by an admin (audit:read) within a date
// range of at most AUDIT_RANGE_MAX_DAYS. Values arrive as stored: secret and personal-data columns were written as
// "[redacted]" (references, not copies, M6-16), so nothing of theirs could be unmasked. A cost column is kept as it is,
// so its values are masked here for a viewer without cost:read (COST_COLUMNS, ADR-001 §7a).
import { after, auditLog, changeReasons, onIndiaDays, platformTx, roles } from '@radcore/db/platform';
import { vAuditedTables, vAuditLabels } from '@radcore/db/views';
import { idString, maskOf } from '@radcore/lib-common';
import { and, asc, desc, eq, inArray, or } from 'drizzle-orm';
import { z } from 'zod';
import { CATALOG } from './auth/roles-admin.ts';
import type { listAuditedTables, listAuditTrail } from './contract.ts';
import type { Ctx } from './ctx.ts';
import { isoMoment, pageRows } from './lists.ts';
import { principalsOf } from './principals.ts';
import { auditPageStart } from './security-events.ts';

type Input = z.output<typeof listAuditTrail.input>;
type Output = z.input<typeof listAuditTrail.output>;
type Row = Output['items'][number];

const REDACTED = '[redacted]';

/** The audited columns that hold a cost, by table (ADR-001 §7a), each added in the PR that adds it:
 * tools/cost-columns.test.ts fails on an audited money column that's neither here nor on its list of non-costs. */
export const COST_COLUMNS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  items: Object.freeze(['purchase_price']),
  // A compare row's figures, some of them purchases or the stock value (RAD-167): all masked in the trail.
  reconciliation_runs: Object.freeze(['vyapar', 'radcore', 'difference']),
  // Stock at cost: a movement's value and its per-unit rate (ADR-006 §4).
  stock_movements: Object.freeze(['value', 'rate']),
  // What a delivery line went out at, and a return line's share of it (RAD-112, ADR-006 §4).
  // A serialised unit's own cost, and what it moved at (D-105).
  units: Object.freeze(['cost']),
  unit_events: Object.freeze(['value']),
  delivery_lines: Object.freeze(['value']),
  delivery_return_lines: Object.freeze(['value']),
  // The goods' cost an invoice line moves from GDNI to COGS (RAD-113, ADR-006 §6).
  invoice_lines: Object.freeze(['cost']),
  // The goods a credit note takes back, at what they went out at (RAD-114, ADR-006 §4).
  credit_note_lines: Object.freeze(['cost']),
  // What a transfer, a count's difference and an adjustment moved at (RAD-141, ADR-008 §9, §10).
  stock_transfer_lines: Object.freeze(['value']),
  stock_count_lines: Object.freeze(['value']),
  stock_adjustment_lines: Object.freeze(['value']),
  // The agreed value opening stock comes in at (RAD-162, ADR-009 §14; CA-27).
  opening_balance_lines: Object.freeze(['value']),
  // What a challan's inputs went at, and a receipt's inputs used and lost (RAD-142, ADR-008 §11). The job worker's
  // charge isn't a cost: it's the document's own figure, which operations sees (RC-164).
  job_work_challan_lines: Object.freeze(['value']),
  job_work_receipt_lines: Object.freeze(['used_value', 'lost_value']),
  // What the supplier is paid for: every rate, value, tax and total on a PO, a receipt, a bill and a return with its debit
  // note (RAD-232, ADR-001 §7a). A supplier's credit note and the PO limits stay as they were.
  purchase_orders: Object.freeze(['approved_total', 'taxable', 'cgst', 'sgst', 'igst', 'round_off', 'total']),
  purchase_order_lines: Object.freeze(['rate', 'foreign_rate', 'taxable', 'cgst', 'sgst', 'igst', 'line_total']),
  goods_receipts: Object.freeze(['value']),
  goods_receipt_lines: Object.freeze(['rate', 'accepted_value', 'rejected_value']),
  // A Vyapar bill still unpaid and its billed lines (RAD-166), costs as a purchase bill's are.
  opening_bills: Object.freeze(['total']),
  opening_bill_lines: Object.freeze(['taxable', 'tax']),
  purchase_bills: Object.freeze(['stated_total', 'taxable', 'cgst', 'sgst', 'igst', 'round_off', 'total', 'tds', 'owed']),
  purchase_bill_lines: Object.freeze(['grni_value', 'jwcb_value', 'rate', 'amount', 'taxable', 'cgst', 'sgst', 'igst', 'line_total', 'credit_cgst',
    'credit_sgst', 'credit_igst', 'rcm_cgst', 'rcm_sgst', 'rcm_igst']),
  import_shipment_costs: Object.freeze(['amount']),
  supplier_returns: Object.freeze(['unbilled_value', 'taxable', 'cgst', 'sgst', 'igst', 'round_off', 'total']),
  supplier_return_debits: Object.freeze(['rate', 'taxable', 'cgst', 'sgst', 'igst']),
  supplier_return_lines: Object.freeze(['rate', 'unbilled_value']),
});

// What reading a record of each kind in v_audit_labels takes (RAD-277): without it, at every scope, the trail says
// only what kind of record it is, never its name or number.
const LABEL_READS: Readonly<Record<string, readonly string[]>> = {
  'sales:read': ['invoices', 'credit_notes', 'deliveries', 'delivery_returns', 'sales_quotes', 'sales_orders'],
  'bookings:read': ['vehicle_bookings'],
  'purchasing:read': ['purchase_orders', 'goods_receipts', 'purchase_bills', 'supplier_returns', 'supplier_credits'],
  'expenses:read': ['expenses', 'expense_categories'],
  'payments:read': ['payments', 'transfers', 'gst_payments'],
  'tds:read': ['tds_deposits'],
  'journal:read': ['journal_entries', 'accounts'],
  'jobs:read': ['jobs'],
  'stock:read': ['stock_transfers', 'stock_counts', 'stock_adjustments', 'job_work_challans', 'job_work_receipts'],
  'reports:read': ['opening_balances'],
  'parties:read': ['parties'],
  'items:read': ['items', 'item_categories'],
  'locations:read': ['locations'],
  'prices:read': ['price_lists'],
  'leads:read': ['leads'],
  'leads:setup': ['lead_sources'],
  'campaigns:read': ['campaigns'],
  'employees:read': ['employees'],
  'users:read': ['users'],
};
const NEEDS = new Map(Object.entries(LABEL_READS).flatMap(([permission, tables]) => tables.map((table) => [table, permission] as const)));
// No record has an empty owner, so this asks for the permission over everyone's records.
const mayName = (ctx: Ctx, table: string) => {
  const permission = NEEDS.get(table);
  return permission !== undefined && ctx.can(permission, { owner: '' });
};

// A file's address inside the store says nothing to a reader, so it isn't answered (RAD-277).
const INTERNAL = new Set(['store_key']);

// A record's id as a value holds it: bare, or a person's as "user:<id>".
const idIn = (v: unknown) => (typeof v === 'string' && idString().safeParse(v.replace(/^user:/, '')).success ? v.replace(/^user:/, '') : null);

/** The kind, and the name or number where this viewer may see it, of each id on the page, in one read. */
async function labelsOf(ctx: Ctx, ids: readonly string[]): Promise<Map<string, { table: string; label: string | null }>> {
  const rows = ids.length === 0 ? [] : await platformTx(ctx).select({ table: vAuditLabels.tableName, id: vAuditLabels.id, label: vAuditLabels.label })
    .from(vAuditLabels).where(inArray(vAuditLabels.id, [...ids]));
  return new Map(rows.map((r) => [r.id ?? '', { table: r.table ?? '', label: mayName(ctx, r.table ?? '') ? r.label : null }]));
}

// Set-up records keyed by a role: "key", or "key,permission".
const ROLE_KEYED = new Set(['roles', 'role_grants', 'role_templates', 'discount_limits', 'purchase_order_limits']);

type RoleRow = { tableName: string; recordId: string; changed: Row['changed'] };

/** For each row: its own name if it is such a row, and a person's `role` value's, as the Roles screen says them. A deleted
 * role keeps its key. Row by row: the limits and the role itself share one record id under different tables. */
async function roleRefsOf(ctx: Ctx, rows: readonly RoleRow[]): Promise<(row: RoleRow) => [string, { table: string; label: string }][]> {
  const held = (r: RoleRow) => Object.values(r.changed['role'] ?? {}).filter((v) => typeof v === 'string');
  if (!rows.some((r) => ROLE_KEYED.has(r.tableName) || held(r).length > 0)) return () => [];
  const names = new Map((await platformTx(ctx).select({ key: roles.key, name: roles.name }).from(roles)).map((r) => [r.key, r.name]));
  const ref = (table: string, key: string, said = '') => ({ table, label: `${names.get(key) ?? key}${said}` });
  return (r) => {
    const [role = '', permission] = r.recordId.split(',');
    const own: [string, ReturnType<typeof ref>][] = !ROLE_KEYED.has(r.tableName) ? []
      : [[r.recordId, ref(r.tableName, role, permission === undefined ? '' : `: ${CATALOG.get(permission)?.label ?? permission}`)]];
    return [...held(r).map((key): [string, ReturnType<typeof ref>] => [key, ref('roles', key)]), ...own];
  };
}

/** The documents with exactly this number that this viewer may see. */
async function numberedRecords(ctx: Ctx, number: string): Promise<{ table: string; id: string }[]> {
  const rows = await platformTx(ctx).select({ table: vAuditLabels.tableName, id: vAuditLabels.id }).from(vAuditLabels)
    .where(and(eq(vAuditLabels.numbered, true), eq(vAuditLabels.label, number)));
  return rows.map((r) => ({ table: r.table ?? '', id: r.id ?? '' })).filter((r) => mayName(ctx, r.table));
}

/** listAuditTrail (audit:read): newest first. */
export async function listAuditTrailPage(ctx: Ctx, input: Input): Promise<Output> {
  const { occurred, tableName, recordId, principal, op, number } = input.filter;
  const key = auditPageStart(occurred, input.after);
  const tx = platformTx(ctx);
  // A document's rows and its lines' rows.
  const numbered = number === undefined ? undefined : await numberedRecords(ctx, number);
  const rows = await tx.select({
    id: auditLog.id, occurredAt: auditLog.occurredAt, seq: auditLog.seq, tableName: auditLog.tableName,
    recordId: auditLog.recordId, op: auditLog.op, changed: auditLog.changed, createdBy: auditLog.createdBy,
    reasonId: auditLog.reasonId, ownerId: auditLog.ownerId,
  }).from(auditLog)
    .where(and(
      onIndiaDays(auditLog.occurredAt, occurred),
      tableName === undefined ? undefined : eq(auditLog.tableName, tableName),
      recordId === undefined ? undefined : eq(auditLog.recordId, recordId),
      principal === undefined ? undefined : eq(auditLog.createdBy, principalKey(principal)),
      op === undefined ? undefined : eq(auditLog.op, op),
      // Table and id together, as ix_audit_log_table_record has them; with no document, inArray of nothing matches nothing.
      numbered === undefined ? undefined : or(
        ...numbered.map((d) => and(eq(auditLog.tableName, d.table), eq(auditLog.recordId, d.id))),
        inArray(auditLog.ownerId, numbered.map((d) => d.id))),
      after([auditLog.occurredAt, auditLog.seq], key && [key.occurredAt, key.seq], 'desc'),
    ))
    .orderBy(desc(auditLog.occurredAt), desc(auditLog.seq))
    .limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ occurredAt: last.occurredAt, seq: last.seq }));
  // The names of the people on this page, in one read.
  const principalOf = await principalsOf(ctx, page.map((r) => r.createdBy));
  // The reasons on this page, in one read (RAD-36): the rows hold only their ids.
  const reasonIds = [...new Set(page.map((r) => r.reasonId).filter((r): r is string => r !== null))];
  const reasons = new Map(reasonIds.length === 0 ? [] : (await tx.select({ id: changeReasons.id, reason: changeReasons.reason })
    .from(changeReasons).where(inArray(changeReasons.id, reasonIds))).map((c) => [c.id, c.reason]));
  const seesCost = ctx.shows('cost');
  // Read from what is answered, so a masked or redacted value is never looked up.
  const shown = page.map((r) => {
    const changed = changedOf(r.op, r.changed, seesCost ? [] : COST_COLUMNS[r.tableName] ?? []);
    const ids = [r.recordId, r.ownerId, ...Object.values(changed).flatMap((pair) => Object.values(pair))]
      // A setting that names several places holds their ids with commas.
      .flatMap((v): unknown[] => (typeof v === 'string' ? v.split(',') : [v])).map(idIn).filter((id) => id !== null);
    return { ...r, changed, ids };
  });
  const labels = await labelsOf(ctx, [...new Set(shown.flatMap((r) => r.ids))]);
  const roleRefs = await roleRefsOf(ctx, shown);
  return {
    items: shown.map((r) => ({
      id: r.id,
      occurredAt: isoMoment(r.occurredAt),
      principal: principalOf(r.createdBy),
      tableName: r.tableName,
      recordId: r.recordId,
      op: z.enum(['insert', 'update', 'delete']).parse(r.op),
      changed: r.changed,
      // A line's record: the document or master it is part of.
      ownerId: r.ownerId === r.recordId ? null : r.ownerId,
      refs: Object.fromEntries([...r.ids.flatMap((id) => { const ref = labels.get(id); return ref === undefined ? [] : [[id, ref] as const]; }), ...roleRefs(r)]),
      reason: r.reasonId === null ? null : reasons.get(r.reasonId) ?? null,
    })),
    next,
  };
}

/** listAuditedTables (audit:read): every table the audit trigger watches, for the viewer's filter. */
export async function listAuditedTablesList(ctx: Ctx): Promise<z.input<typeof listAuditedTables.output>> {
  const rows = await platformTx(ctx).select({ tableName: vAuditedTables.tableName }).from(vAuditedTables)
    .orderBy(asc(vAuditedTables.tableName));
  return { tables: rows.map((r) => r.tableName ?? '').filter((t) => t !== '') };
}

// The filter's principal as audit rows store it: a bare id is a user's (the screen's person picker sends one).
const principalKey = (p: string) => (p.includes(':') ? p : `user:${p}`);

// As stored (ADR-005 §7c): an insert's columns hold the new value, a delete's the old, an update's { old, new }; a
// redacted column holds "[redacted]" alone. The answer always says which side a value was on. A `hidden` column's
// values (a cost, for a viewer without cost:read) come back as the mask; a null stays null, as it gives nothing away.
const stored = z.record(z.string(), z.json());
function changedOf(op: string, changed: unknown, hidden: readonly string[]): Row['changed'] {
  return Object.fromEntries(Object.entries(stored.parse(changed)).filter(([column]) => !INTERNAL.has(column)).map(([column, v]): [string, Row['changed'][string]] => {
    const shown = (x: z.output<ReturnType<typeof z.json>>) => (hidden.includes(column) && x !== null ? maskOf(x, 'cost') : x);
    if (op === 'insert') return [column, { new: shown(v) }];
    if (op === 'delete') return [column, { old: shown(v) }];
    if (v === REDACTED) return [column, { old: REDACTED, new: REDACTED }];
    const pair = z.object({ old: z.json(), new: z.json() }).parse(v);
    return [column, { old: shown(pair.old), new: shown(pair.new) }];
  }));
}
