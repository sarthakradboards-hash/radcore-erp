// The checks every sale goes through (M3-07, RAD-111; RC-061, RC-131), and the one way to override them. Each stage
// that commits a sale (confirming an order, a delivery, an invoice, handing back a repaired vehicle) asks checkSale
// again, so a party that went over its limit or fell overdue since the order is stopped at the next step too.
// - Credit: the party's exposure is its net Debtors balance, plus what it has been delivered and not billed, plus this
//   document; over its limit, or with a bill past its credit days, needs someone else's approval. A party with no limit
//   set has no credit, and one with no days of its own has accounts.default_credit_days (Sarthak on RAD-111).
// - Price, only on lines with a price set: below the item's average cost at the place (the moving average, landed
//   cost included; the purchase price when nothing is on hand), or below the list rate by more than the person's
//   discount limit (RAD-98, 0% by default), needs approval: the document's maker's limit, whoever reads it. A stock item
//   with no cost at all needs it too.
// The arithmetic is checks-rules.ts's. An override goes through defineApproval (RAD-38) with overrideApproval below.
import { deliveries, invoices, salesOrders, salesTx } from '@radcore/db/sales';
import { dec, roundMoney, type DecimalInput, type Money } from '@radcore/lib-common';
import { DEFAULT_CREDIT_DAYS, getPartyById, partyNames, partyReceivable } from '@radcore/lib-accounts';
import { aboutEach, AppError, readableIds, roleOf, versionHash, type ApprovalSpec, type ApprovalVersion, type Ctx } from '@radcore/lib-platform';
import { averageCost, dearestCost, purchasePrices, unstockedItems } from '@radcore/lib-stock';
import { eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import type { saleCheck } from '../contract/checks.ts';
import { costResult, creditResult, discountPercent, issuesOf, noListRate, overDiscount, type CheckIssue } from './checks-rules.ts';
import { counterCustomer } from './delivered.ts';
import { discountLimitOf } from './discounts.ts';

/** The stages a sale is checked at (RC-061). */
type SaleStage = 'confirm' | 'deliver' | 'invoice' | 'handback';

/** One line of the sale, as the document holds it. */
export type SaleLine = Readonly<{
  itemId: string;
  /** Where it's sold from; null: the sellable places together. */
  locationId: string | null;
  /** The rate after discount, per base unit, before GST (the architect on RAD-111); null where no price is set at this
   * stage, so no price check runs. */
  rate: DecimalInput | null;
  /** The list rate on the same basis; null: no list price, so no discount is judged. */
  listRate: DecimalInput | null;
  /** The serialised units a quick bill's line names: judged against their own cost, not the
   * average (ADR-006 §4, D-105). */
  serials?: readonly string[];
}>;

/** What a stage asks about. */
export type SaleCheck = Readonly<{
  stage: SaleStage;
  partyId: string;
  /** The document's business date. */
  on: string;
  /** What this document adds to what the party owes, counted once with notInvoiced: at confirm, the order's total; at
   * deliver, this delivery's value (not yet posted, so not in notInvoiced); at invoice, only what the invoice adds beyond
   * its deliveries, which notInvoiced already holds; at handback, the job card's unpaid total. */
  adds: DecimalInput;
  /** Delivered to the party and not yet billed: the stage passes delivered.ts's deliveredNotInvoiced. */
  notInvoiced?: DecimalInput;
  /** A held quick bill's planned payments, not yet taken, off what's owed, so its override is judged as completing it
   * will be, with its receipts taken first (the architect on RAD-115). Only the hold's override passes it. */
  paidNow?: DecimalInput;
  lines: readonly SaleLine[];
  /** Who priced it: the document's maker (its created_by, "user:<id>"). Its discounts are judged by their role's limit,
   * never the reader's, so the maker, an override's approver and whoever confirms or posts it see the same issues
   * (the architect on RAD-112). */
  pricedBy: string;
}>;

/** The answer, in the contract's shape: every figure, each line's result, and the issues that need approval. */
export type SaleCheckResult = z.input<typeof saleCheck>;

/** Checks a sale at one stage. It reads, and changes nothing. */
export async function checkSale(ctx: Ctx, s: SaleCheck): Promise<SaleCheckResult> {
  const party = await getPartyById(ctx, { id: s.partyId });
  // The Counter customer's bill is paid in full before it's confirmed (walk_in_pays_in_full), so it has no credit to judge:
  // nothing owed, nothing added, and its history isn't read (delivered.ts's counterCustomer says why that holds).
  const walkIn = await counterCustomer(ctx, s.partyId);
  const owed = walkIn ? { outstanding: '0.00', oldestUnpaid: null, oldestDue: null }
    : await partyReceivable(ctx, s.partyId, s.on, party.creditDays ?? ctx.settings.get(DEFAULT_CREDIT_DAYS));
  const notInvoiced = dec(s.notInvoiced ?? '0').toFixed(2);
  const outstanding = dec(owed.outstanding).minus(dec(s.paidNow ?? '0')).toFixed(2);
  const credit = creditResult({ limit: party.creditLimit, outstanding, notInvoiced, adds: walkIn ? '0.00' : s.adds,
    oldestDue: owed.oldestDue, on: s.on });
  const priced = s.lines.filter((l) => l.rate !== null);
  const limit = priced.length === 0 ? '0' : await discountLimitOf(ctx, await roleOf(ctx, s.pricedBy));
  // The named units' cost, else the average at the place, else the item's purchase price; each read once per line.
  const averages = await Promise.all(s.lines.map(async (l) => (l.rate === null ? null
    : await dearestCost(ctx, l.itemId, l.serials ?? []) ?? await averageCost(ctx, l.itemId, l.locationId))));
  const missing = s.lines.filter((l, i) => l.rate !== null && averages[i] === null).map((l) => l.itemId);
  const prices = missing.length === 0 ? new Map<string, string | null>() : await purchasePrices(ctx, missing);
  // A service item (not stocked, ADR-011 §6) has no cost to fall below: it never needs the cost_unknown override.
  const service = await unstockedItems(ctx, priced.map((l) => l.itemId));
  const lines = s.lines.map((l, i) => {
    if (l.rate === null) return { itemId: l.itemId, cost: null, check: 'not_priced' as const, discount: '0.000000', overDiscount: false };
    const cost = averages[i] ?? prices.get(l.itemId) ?? null;
    return { itemId: l.itemId, cost, check: service.has(l.itemId) ? 'ok' as const : costResult(l.rate, cost), discount: discountPercent(l.listRate, l.rate),
      overDiscount: overDiscount(l.listRate, l.rate, limit) };
  });
  return {
    stage: s.stage,
    credit: { limit: party.creditLimit, outstanding, notInvoiced, adds: dec(s.adds).toFixed(2) as Money,
      after: credit.after, overLimit: credit.overLimit, overdue: credit.overdue, oldestUnpaid: owed.oldestUnpaid },
    lines,
    // A priced line with no list rate needs approval too (the architect's #256), as one with no cost does.
    issues: issuesOf(credit, lines.map((l, i) => ({ cost: l.check === 'not_priced' ? 'ok' : l.check,
      noListRate: noListRate(s.lines[i]?.rate ?? null, s.lines[i]?.listRate ?? null), overDiscount: l.overDiscount }))),
  };
}

/**
 * What a held quick bill's approved order override lets its own delivery and invoice through on, in completing it (the
 * architect on RAD-115): the order, the kinds of issue approved, and what was owed then. Library-only, never from a
 * route's input. A stage passes only with issues of those kinds and no more owed; the stage checks it's that order's
 * whole delivery, or the invoice of exactly that delivery.
 */
export type ApprovedThrough = Readonly<{ orderId: string; deliveryId?: string; kinds: readonly string[]; after: DecimalInput }>;

/** Whether a stage's check is covered by the order's approval: issues of approved kinds only, and owed no more. */
export const coveredBy = (through: ApprovedThrough, r: SaleCheckResult): boolean =>
  r.issues.every((i) => through.kinds.includes(i.code)) && dec(r.credit.after).lte(dec(through.after));

/** What an override's approver approves, by its hash: the document's own figures, and the issues it overrides. No
 * balance or cost goes in, so the version doesn't move while it's decided, and an approver without cost:read can still
 * decide it (the figures behind a cost issue are cost(), in checkSale's answer). */
export type OverrideVersion = { figures: ApprovalVersion; issues: CheckIssue[] };

/**
 * The approval spec for overriding a sale's checks (RAD-38, ADR-001 §8b), for each kind of document to mount with
 * defineApproval and its own approvalContracts. The document says how to read its figures and what it asks checkSale;
 * the issues are worked out as the request is made and as it's decided, so a party that paid in between, or a price that
 * changed, makes the version change and the request go stale (version_changed). Approving only records that the
 * override was granted, on the document's row (what judged() works out, for `table`'s own documents) or by `approved`: the document posts
 * later, so nothing approving does moves what was approved. A refusal leaves the document a draft, to change or to ask
 * again, unless `rejected` says otherwise.
 */
/** The documents whose row an approved override is recorded on, by table name. */
const RECORDS: Readonly<Record<string, typeof salesOrders | typeof deliveries | typeof invoices>> = { sales_orders: salesOrders, deliveries, invoices };

export function overrideApproval(o: Readonly<{
  kind: string;
  table: string;
  parts?: readonly string[];
  /** `total` is the amount the queue's row shows (RAD-272). */
  read: (ctx: Ctx, documentId: string, opts: { forUpdate: boolean }) => Promise<{ figures: ApprovalVersion; sale: SaleCheck; total: DecimalInput } | null>;
  /** A number that exists while each document waits, for its row (a delivery's order). */
  refs?: (ctx: Ctx, documentIds: readonly string[]) => Promise<ReadonlyMap<string, string | null>>;
  shown?: ApprovalSpec<OverrideVersion>['shown'];
  approved?: ApprovalSpec<OverrideVersion>['approved'];
  rejected?: ApprovalSpec<OverrideVersion>['rejected'];
}>): ApprovalSpec<OverrideVersion> & { judged(ctx: Ctx, id: string): Promise<Judged | null> } {
  // What each version's row says, kept from working it out, so the list never runs checkSale twice (RAD-272).
  const said = new WeakMap<OverrideVersion, { partyId: string; date: string; total: Money; over: Money; noCredit: boolean; costs: (string | null)[] }>();
  const spec: ApprovalSpec<OverrideVersion> & { judged(ctx: Ctx, id: string): Promise<Judged | null> } = {
    kind: o.kind,
    table: o.table,
    ...(o.shown === undefined ? {} : { shown: o.shown }),
    ...(o.parts === undefined ? {} : { parts: o.parts }),
    async version(ctx, id, opts) {
      const doc = await o.read(ctx, id, opts);
      if (doc === null) return null;
      const r = await checkSale(ctx, doc.sale);
      const version = { figures: doc.figures, issues: r.issues };
      said.set(version, { partyId: doc.sale.partyId, date: doc.sale.on, total: roundMoney(doc.total),
        over: roundMoney(dec(r.credit.after).minus(dec(r.credit.limit ?? '0'))),
        noCredit: noCredit(r.credit.limit), costs: r.lines.map((l) => (typeof l.cost === 'string' ? l.cost : null)) });
      return version;
    },
    async about(ctx, rows) {
      const record = RECORDS[o.table];
      if (record === undefined) return new Map();
      const ids = rows.map((r) => r.recordId);
      // An order is its maker's; a delivery and an invoice name their owner (ADR-007 §1, §7).
      const owned = await salesTx(ctx).select({ id: record.id, owner: 'owner' in record ? record.owner : record.createdBy })
        .from(record).where(inArray(record.id, ids));
      const names = await partyNames(ctx, rows.flatMap((r) => said.get(r.version)?.partyId ?? []));
      const refs = await o.refs?.(ctx, ids);
      // What it's over its limit by tells what the customer owes, so it needs the all-parties key.
      const mayOwe = ctx.can('receivables:read', { owner: '' });
      return aboutEach(rows, readableIds(owned, (owner) => ctx.can('sales:read', { owner })), (version, id) => {
        const f = said.get(version);
        if (f === undefined) return {};
        // Below cost says the cost, one entry for each different one, only to a reader who may see costs (cost:read).
        const below = !ctx.can('cost:read') ? []
          : [...new Set(version.issues.flatMap((i) => (i.code === 'below_cost' ? [f.costs[i.line] ?? null] : [])))].flatMap((c) => (c === null ? [] : [roundMoney(c)]));
        return { name: names.get(f.partyId) ?? null, ref: refs?.get(id) ?? null, date: f.date, amount: f.total,
          why: [...new Set(version.issues.map((i) => i.code))].flatMap((code) => (code === 'below_cost' && below.length > 0
            ? [...new Set(below)].map((amount) => ({ code: code as string, amount }))
            : [{ code: code === 'over_limit' && f.noCredit ? 'no_credit' : code, amount: code === 'over_limit' && mayOwe ? f.over : null }])) };
      });
    },
    /** What approving records on the document: the version's hash, and what the party would owe after it (RAD-135).
     * shortcut: the figure is the decision's, worked out as it's decided, not the one the approver was shown, so a
     * balance grown in between is recorded at the larger figure (a small window; the architect on #338). Upgrade by
     * passing the shown figure on decide. */
    async judged(ctx, id) {
      const doc = await o.read(ctx, id, { forUpdate: false });
      if (doc === null) return null;
      const r = await checkSale(ctx, doc.sale);
      return { overrideVersion: versionHash({ figures: doc.figures, issues: r.issues }), overrideAfter: r.credit.after };
    },
    approved: o.approved ?? (async (ctx, id) => {
      const judged = await spec.judged(ctx, id);
      const record = RECORDS[o.table];
      if (judged !== null && record !== undefined) await salesTx(ctx).update(record).set(judged).where(eq(record.id, id));
    }),
    ...(o.rejected === undefined ? {} : { rejected: o.rejected }),
  };
  return spec;
}

/** How each check issue reads to the person, for every document the checks stop. */
const ISSUE_WORDS: Readonly<Record<string, string>> = {
  over_limit: 'This takes the party over its credit limit',
  overdue: 'The party has a bill past its credit days',
  below_cost: 'This line is priced below the item’s cost',
  cost_unknown: 'This item has no cost to check its price against',
  no_list_rate: 'This item has no price on the party’s price list to check its discount against',
  over_discount: 'This line’s price is further below its list price than your discount limit allows',
};

/** No limit set, or one of 0: the customer has no credit, and any amount owed is over it (K7). */
export const noCredit = (limit: string | null) => limit === null || dec(limit).eq(0);
const NO_CREDIT = 'This customer has no credit, and this sale would leave them owing';

/** The issues a person may be told of. A cost reason would let someone without cost:read find the cost by trying prices
 * (RAD-278, D-095), so it's left out: the refusal still says approval is needed. The approval's own version keeps it. */
export function toldTo(ctx: Ctx, issues: readonly CheckIssue[]): readonly CheckIssue[] {
  if (ctx.principal.kind !== 'user' || ctx.can('cost:read')) return issues;
  return issues.filter((i) => i.code !== 'below_cost' && i.code !== 'cost_unknown');
}

/** A stage's check passes with no issues, or with an override approved for exactly these figures and issues (and no more
 * owed, refuseGrown); else it's refused, `needs_override`, naming each issue: `This <what> needs … before it’s <done>`. */
export function overridden(ctx: Ctx, d: { overrideVersion: string | null; overrideAfter: string | null }, figures: ApprovalVersion,
  r: SaleCheckResult, what: string, done: string, say?: (issue: CheckIssue) => string | undefined): void {
  if (r.issues.length === 0) return;
  if (d.overrideVersion === null || d.overrideVersion !== versionHash({ figures, issues: r.issues } satisfies OverrideVersion)) {
    throw new AppError('needs_override', `This ${what} needs an approved override before it’s ${done}`,
      toldTo(ctx, r.issues).map((i) => ({ path: 'line' in i ? ['lines', i.line] : ['partyId'], code: i.code, message: say?.(i) ?? (i.code === 'over_limit' && noCredit(r.credit.limit) ? NO_CREDIT : ISSUE_WORDS[i.code]) ?? i.code })));
  }
  refuseGrown(d.overrideAfter, r, what);
}

/** The columns an approval sets on its document, beside each other. */
export type Judged = { overrideVersion: string; overrideAfter: string };

/** An approved over_limit holds only for what the party would owe as it was judged (the architect on RAD-135): owing more
 * now, or no figure recorded, is asked again. A later change of the limit moves neither. */
function refuseGrown(approvedAfter: string | null, r: SaleCheckResult, what: string): void {
  if (!r.issues.some((i) => i.code === 'over_limit')) return;
  if (approvedAfter !== null && dec(r.credit.after).lte(dec(approvedAfter))) return;
  throw new AppError('version_changed', `The party owes more than when this ${what} was approved: ask for its approval again`);
}
