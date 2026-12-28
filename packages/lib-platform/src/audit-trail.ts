// The audit trail (RAD-30 part 2, ADR-005 §7c): the audit trigger's rows, read by an admin (audit:read) within a date
// range of at most AUDIT_RANGE_MAX_DAYS. Values arrive as stored: secret and personal-data columns were written as
// "[redacted]" (references, not copies, M6-16), so nothing of theirs could be unmasked. A cost column is kept as it is,
// so its values are masked here for a viewer without cost:read (COST_COLUMNS, ADR-001 §7a).
import { after, auditLog, changeReasons, onIndiaDays, platformTx } from '@radcore/db/platform';
import { vAuditedTables } from '@radcore/db/views';
import { maskOf } from '@radcore/lib-common';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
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
  purchase_order_lines: Object.freeze(['rate', 'taxable', 'cgst', 'sgst', 'igst', 'line_total']),
  goods_receipts: Object.freeze(['value']),
  goods_receipt_lines: Object.freeze(['rate', 'accepted_value', 'rejected_value']),
  // A Vyapar bill still unpaid and its billed lines (RAD-166), costs as a purchase bill's are.
  opening_bills: Object.freeze(['total']),
  opening_bill_lines: Object.freeze(['taxable', 'tax']),
  purchase_bills: Object.freeze(['stated_total', 'taxable', 'cgst', 'sgst', 'igst', 'round_off', 'total', 'tds', 'owed']),
  purchase_bill_lines: Object.freeze(['grni_value', 'jwcb_value', 'rate', 'amount', 'taxable', 'cgst', 'sgst', 'igst', 'line_total', 'credit_cgst',
    'credit_sgst', 'credit_igst', 'rcm_cgst', 'rcm_sgst', 'rcm_igst']),
  supplier_returns: Object.freeze(['unbilled_value', 'taxable', 'cgst', 'sgst', 'igst', 'round_off', 'total']),
  supplier_return_debits: Object.freeze(['rate', 'taxable', 'cgst', 'sgst', 'igst']),
  supplier_return_lines: Object.freeze(['rate', 'unbilled_value']),
});

/** listAuditTrail (audit:read): newest first. */
export async function listAuditTrailPage(ctx: Ctx, input: Input): Promise<Output> {
  const { occurred, tableName, recordId, principal, op } = input.filter;
  const key = auditPageStart(occurred, input.after);
  const tx = platformTx(ctx);
  const rows = await tx.select({
    id: auditLog.id, occurredAt: auditLog.occurredAt, seq: auditLog.seq, tableName: auditLog.tableName,
    recordId: auditLog.recordId, op: auditLog.op, changed: auditLog.changed, createdBy: auditLog.createdBy,
    reasonId: auditLog.reasonId,
  }).from(auditLog)
    .where(and(
      onIndiaDays(auditLog.occurredAt, occurred),
      tableName === undefined ? undefined : eq(auditLog.tableName, tableName),
      recordId === undefined ? undefined : eq(auditLog.recordId, recordId),
      principal === undefined ? undefined : eq(auditLog.createdBy, principalKey(principal)),
      op === undefined ? undefined : eq(auditLog.op, op),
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
  return {
    items: page.map((r) => ({
      id: r.id,
      occurredAt: isoMoment(r.occurredAt),
      principal: principalOf(r.createdBy),
      tableName: r.tableName,
      recordId: r.recordId,
      op: z.enum(['insert', 'update', 'delete']).parse(r.op),
      changed: changedOf(r.op, r.changed, seesCost ? [] : COST_COLUMNS[r.tableName] ?? []),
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
  return Object.fromEntries(Object.entries(stored.parse(changed)).map(([column, v]): [string, Row['changed'][string]] => {
    const shown = (x: z.output<ReturnType<typeof z.json>>) => (hidden.includes(column) && x !== null ? maskOf(x, 'cost') : x);
    if (op === 'insert') return [column, { new: shown(v) }];
    if (op === 'delete') return [column, { old: shown(v) }];
    if (v === REDACTED) return [column, { old: REDACTED, new: REDACTED }];
    const pair = z.object({ old: z.json(), new: z.json() }).parse(v);
    return [column, { old: shown(pair.old), new: shown(pair.new) }];
  }));
}
