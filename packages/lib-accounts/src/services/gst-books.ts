// Each filed 3B ties to the ledger, box by box (M5-07, RAD-164; ADR-010 §8; ADR-006 §7), for the books check: a filed
// month is locked, so a difference can only come from a bug, and the problem names the month. As filed means as the
// filing's snapshot keeps the 3B; the ledger is read by entry kind and business date, and the settlement by its source.
import { accounts, accountsTx, gstFilings, gstPayments, journalEntries, journalLines } from '@radcore/db/accounts';
import { dec, period, roundMoney, type Decimal } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { and, eq, gte, inArray, isNotNull, isNull, lte, not, sum } from 'drizzle-orm';

const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;
type Head = (typeof HEADS)[number];
type Heads = Record<Head, string>;
type Filed3b = { t31: { a: Heads; d: Heads }; t4: { a2: Heads; a3: Heads; a5: Heads; b1: Heads; b2: Heads; d1: Heads } };
export type GstBooksProblem = { check: 'gst_return' | 'gst_cash_ledger'; itemId: null; locationId: null; message: string };

const OUTWARD = ['invoice', 'credit_note'];
const INWARD = ['purchase_bill', 'supplier_return', 'supplier_credit', 'expense'];
const total = (h: Heads): Decimal => HEADS.reduce<Decimal>((s, k) => s.plus(dec(h[k])), dec('0'));

/** Each system account's debits less credits over `where`, by its key. */
async function bySystemKey(ctx: Ctx, keys: readonly string[], where: Parameters<typeof and>[number]): Promise<Map<string, Decimal>> {
  const rows = await accountsTx(ctx).select({ key: accounts.systemKey, debit: sum(journalLines.debit), credit: sum(journalLines.credit) })
    .from(journalLines).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(inArray(accounts.systemKey, [...keys]), where)).groupBy(accounts.systemKey);
  return new Map(rows.map((r) => [r.key ?? '', dec(r.debit ?? '0').minus(dec(r.credit ?? '0'))]));
}

/** The books check's GST lines as at `asAt` (every filing made by then; all when none is given). */
export async function gstBooksProblems(ctx: Ctx, asAt?: string): Promise<GstBooksProblem[]> {
  const tx = accountsTx(ctx);
  const filings = (await tx.select({ id: gstFilings.id, month: gstFilings.month, filedOn: gstFilings.filedOn, snapshot: gstFilings.snapshot })
    .from(gstFilings).where(and(eq(gstFilings.return, 'gstr3b'), isNull(gstFilings.undoneAt), asAt === undefined ? undefined : lte(gstFilings.filedOn, asAt))))
    .flatMap((f) => {
      const s = f.snapshot as { gstr3b?: Filed3b; settlement?: { cash: Heads } };
      return s.gstr3b === undefined ? [] : [{ ...f, g: s.gstr3b, settlement: s.settlement }];
    });
  const problems: GstBooksProblem[] = [];
  const differ = (month: string, box: string, head: string, books: Decimal, filed: Decimal) => {
    if (!books.eq(filed)) {
      problems.push({ check: 'gst_return', itemId: null, locationId: null,
        message: `3B for ${month}, ${box} ${head.toUpperCase()}: the return says ${roundMoney(filed)}, the books ${roundMoney(books)}` });
    }
  };
  // An outward document cancelled is in no 3B (gst_outward_lines keeps only posted ones), but its entry stays in its own
  // month and its mirror in the cancel's: both are left out of 3.1(a)'s ledger side, so neither month differs (auditor-2
  // on #522). An inward one counts in both months on both sides, as gst_inward_lines' signs have it.
  const pairs = await tx.select({ id: journalEntries.id, of: journalEntries.reversesEntryId }).from(journalEntries)
    .where(and(inArray(journalEntries.kind, OUTWARD), isNotNull(journalEntries.reversesEntryId)));
  const cancelled = [...new Set(pairs.flatMap((p) => [p.id, p.of ?? p.id]))];
  for (const f of filings) {
    const month = f.month.slice(0, 7);
    const { start, end } = period(f.month);
    const inMonth = (kinds: readonly string[]) => and(inArray(journalLines.entryKind, [...kinds]), gte(journalLines.businessDate, start),
      lte(journalLines.businessDate, end));
    const out = await bySystemKey(ctx, HEADS.map((h) => `output_${h}`), and(inMonth(OUTWARD),
      cancelled.length === 0 ? undefined : not(inArray(journalLines.entryId, cancelled))));
    const inward = await bySystemKey(ctx, [...HEADS.map((h) => `rcm_${h}`), ...HEADS.map((h) => `input_${h}`)], inMonth(INWARD));
    for (const h of HEADS) {
      differ(month, '3.1(a)', h, (out.get(`output_${h}`) ?? dec('0')).negated(), dec(f.g.t31.a[h]));
      differ(month, '3.1(d)', h, (inward.get(`rcm_${h}`) ?? dec('0')).negated(), dec(f.g.t31.d[h]));
      differ(month, '4(A)(5) less 4(B)(1)', h, inward.get(`input_${h}`) ?? dec('0'), dec(f.g.t4.a5[h]).minus(dec(f.g.t4.b1[h])));
    }
    // The settlement, found by its source: the reverse-charge credit moved, and the reversals and reclaims.
    const [entry] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.sourceTable, 'gst_filings'),
      eq(journalEntries.sourceId, f.id), eq(journalEntries.kind, 'gst_settlement'), isNull(journalEntries.reversesEntryId))).limit(1);
    const settled = entry === undefined ? new Map<string, Decimal>()
      : await bySystemKey(ctx, ['rcm_credit_pending', 'itc_reversed'], eq(journalLines.entryId, entry.id));
    differ(month, '4(A)(2) and 4(A)(3)', 'all heads', (settled.get('rcm_credit_pending') ?? dec('0')).negated(),
      total(f.g.t4.a2).plus(total(f.g.t4.a3)));
    differ(month, '4(B)(2) less 4(D)(1)', 'all heads', settled.get('itc_reversed') ?? dec('0'), total(f.g.t4.b2).minus(total(f.g.t4.d1)));
  }
  // The GST Cash Ledger: payments not cancelled, less the cash every live settlement used (its interest and late fee
  // included), against its balance. shortcut: a payment cancelled after `asAt` reads as never paid; upgrade if the
  // check is ever run as at a past day with cancels after it.
  const [paid] = await tx.select({ v: sum(gstPayments.amount) }).from(gstPayments)
    .where(and(isNull(gstPayments.cancelledAt), asAt === undefined ? undefined : lte(gstPayments.businessDate, asAt)));
  const used = filings.reduce<Decimal>((s, f) => (f.settlement === undefined ? s : s.plus(total(f.settlement.cash))), dec('0'));
  const ledger = (await bySystemKey(ctx, ['gst_cash_ledger'], asAt === undefined ? undefined : lte(journalLines.businessDate, asAt))).get('gst_cash_ledger')
    ?? dec('0');
  const expected = dec(paid?.v ?? '0').minus(used);
  if (!ledger.eq(expected)) {
    problems.push({ check: 'gst_cash_ledger', itemId: null, locationId: null,
      message: `The GST Cash Ledger shows ${roundMoney(ledger)}, but payments less the cash settlements used come to ${roundMoney(expected)}` });
  }
  return problems;
}
