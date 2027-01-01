// The ledgers and the day book (M5-14, RAD-160; ADR-009 §13; RC-176). Each page is a keyset page on (business_date,
// posted_at, id), a day's entries in the order they were saved, and no page reads a whole ledger: a ledger page's running balance starts from one indexed aggregate of every
// line before its first row, and the range's opening, closing and totals are aggregates too. The route's REPEATABLE
// READ snapshot keeps them together.
import { accounts, accountsTx, journalEntries, journalLines, parties } from '@radcore/db/accounts';
import { dec, ENTRY_KINDS, idString, roundMoney, type Decimal, type In, type Out } from '@radcore/lib-common';
import { AppError, cursorOf, found, momentKey, pageRows, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, gte, inArray, lt, lte, ne, sql, sum, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { accountLedgerContract, cashBookContract, dayBookContract, partyLedgerContract } from '../contract-reports.ts';
import { takesMoney } from './money-accounts.ts';

const CURSOR = z.object({ date: z.iso.date(), at: momentKey(), id: idString() });
type Key = z.output<typeof CURSOR>;

/** The rows after (`>`) or before (`<`) a page key, as one row comparison, so the index serves it. */
const past = (t: typeof journalLines | typeof journalEntries, k: Key | undefined, side: SQL) =>
  k === undefined ? undefined : sql`(${t.businessDate}, ${t.postedAt}, ${t.id}) ${side} (${k.date}, ${k.at}::timestamptz, ${k.id})`;
/** posted_at as PostgreSQL's text, keeping its microseconds (momentKey). */
const savedAt = (t: typeof journalLines | typeof journalEntries) => sql<string>`${t.postedAt}::text`;
const entryKind = z.enum(ENTRY_KINDS);

/** Debits less credits of the lines `where` picks: one aggregate. */
async function netOf(ctx: Ctx, where: SQL | undefined): Promise<{ debit: Decimal; credit: Decimal }> {
  const [row] = await accountsTx(ctx).select({ debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines).where(where);
  return { debit: dec(row?.debit ?? '0'), credit: dec(row?.credit ?? '0') };
}

type LedgerIn = { filter: { from: string; to: string }; after?: string | undefined; limit: number };

/** One ledger, the lines `owner` picks (an account's, or a party's on every account), a page at a time. */
async function ledger(ctx: Ctx, owner: SQL, { filter: { from, to }, after: cursor, limit }: LedgerIn): Promise<Out<typeof accountLedgerContract>> {
  const key = cursorOf(CURSOR, cursor);
  const rows = await accountsTx(ctx).select({ id: journalLines.id, entryId: journalLines.entryId, number: journalEntries.number,
    kind: journalLines.entryKind, date: journalLines.businessDate, at: savedAt(journalLines), table: journalEntries.sourceTable, sourceId: journalEntries.sourceId,
    accountId: journalLines.accountId, accountName: accounts.name, partyId: journalLines.partyId, debit: journalLines.debit,
    credit: journalLines.credit })
    .from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(owner, gte(journalLines.businessDate, from), lte(journalLines.businessDate, to), past(journalLines, key, sql`>`)))
    .orderBy(asc(journalLines.businessDate), asc(journalLines.postedAt), asc(journalLines.id)).limit(limit + 1);
  const { page, next } = pageRows(rows, limit, (r) => ({ date: r.date, at: r.at, id: r.id }));
  const before = await netOf(ctx, and(owner, lt(journalLines.businessDate, from)));
  const opening = before.debit.minus(before.credit);
  const inRange = await netOf(ctx, and(owner, gte(journalLines.businessDate, from), lte(journalLines.businessDate, to)));
  // The page's balance starts after every line before its first, whatever its date: the previous page's last balance.
  const first = page[0];
  const start = first === undefined ? opening : await netOf(ctx, and(owner, past(journalLines, first, sql`<`)))
    .then((n) => n.debit.minus(n.credit));
  let balance = start;
  const items = page.map((r) => {
    balance = balance.plus(dec(r.debit)).minus(dec(r.credit));
    return { journalLineId: r.id, entryId: r.entryId, entryNumber: r.number, kind: entryKind.parse(r.kind), businessDate: r.date,
      source: { table: r.table, id: r.sourceId }, accountId: r.accountId, accountName: r.accountName, partyId: r.partyId,
      debit: roundMoney(r.debit), credit: roundMoney(r.credit), balance: roundMoney(balance) };
  });
  return { items, next, opening: roundMoney(opening), closing: roundMoney(opening.plus(inRange.debit).minus(inRange.credit)),
    totals: { debit: roundMoney(inRange.debit), credit: roundMoney(inRange.credit) } };
}

/** GET /reports/ledger: an account's ledger. */
export async function accountLedger(ctx: Ctx, input: In<typeof accountLedgerContract>): Promise<Out<typeof accountLedgerContract>> {
  const a = await found(accountsTx(ctx).select({ id: accounts.id }).from(accounts).where(eq(accounts.id, input.filter.accountId)).limit(1),
    'There’s no such account');
  return ledger(ctx, eq(journalLines.accountId, a.id), input);
}

/** GET /reports/party-ledger: a party's lines on every account. */
export async function partyLedger(ctx: Ctx, input: In<typeof partyLedgerContract>): Promise<Out<typeof partyLedgerContract>> {
  const p = await found(accountsTx(ctx).select({ id: parties.id }).from(parties).where(eq(parties.id, input.filter.partyId)).limit(1),
    'There’s no such party');
  return ledger(ctx, eq(journalLines.partyId, p.id), input);
}

/** GET /reports/cash-book: a money account's ledger, each line with its entry's other side, from one read of the page's
 * entries' other lines. A switched-off account's history still reads. */
export async function cashBook(ctx: Ctx, input: In<typeof cashBookContract>): Promise<Out<typeof cashBookContract>> {
  const tx = accountsTx(ctx);
  const { accountId } = input.filter;
  const a = await found(tx.select({ key: accounts.systemKey, parentId: accounts.parentId }).from(accounts).where(eq(accounts.id, accountId)).limit(1),
    'There’s no such account');
  const [parent] = a.parentId === null ? [] : await tx.select({ key: accounts.systemKey }).from(accounts).where(eq(accounts.id, a.parentId)).limit(1);
  if (!takesMoney({ key: a.key, parentKey: parent?.key ?? null })) {
    throw new AppError('not_money_account', 'The cash and bank book is for Cash or a bank account: see its ledger instead');
  }
  const page = await ledger(ctx, eq(journalLines.accountId, accountId), input);
  const entryIds = [...new Set(page.items.map((l) => l.entryId))];
  const others = entryIds.length === 0 ? [] : await tx.select({ entryId: journalLines.entryId, account: accounts.name, party: parties.name })
    .from(journalLines).innerJoin(accounts, eq(accounts.id, journalLines.accountId)).leftJoin(parties, eq(parties.id, journalLines.partyId))
    .where(and(inArray(journalLines.entryId, entryIds), ne(journalLines.accountId, accountId))).orderBy(asc(journalLines.entryId), asc(journalLines.lineNo));
  const byEntry = Map.groupBy(others, (o) => o.entryId);
  const otherSide = (entryId: string) => {
    const lines = byEntry.get(entryId) ?? [];
    return lines.find((l) => l.party !== null)?.party ?? [...new Set(lines.map((l) => l.account))].join(', ');
  };
  return { ...page, items: page.items.map((l) => ({ ...l, otherSide: otherSide(l.entryId) })) };
}

/** GET /reports/day-book: the range's entries, a page at a time, each with its lines, and the range's totals. */
export async function dayBook(ctx: Ctx, { filter: { from, to }, after: cursor, limit }: In<typeof dayBookContract>): Promise<Out<typeof dayBookContract>> {
  const tx = accountsTx(ctx);
  const key = cursorOf(CURSOR, cursor);
  const rows = await tx.select({ id: journalEntries.id, number: journalEntries.number, kind: journalEntries.kind, date: journalEntries.businessDate, at: savedAt(journalEntries),
    table: journalEntries.sourceTable, sourceId: journalEntries.sourceId, reversesEntryId: journalEntries.reversesEntryId }).from(journalEntries)
    .where(and(gte(journalEntries.businessDate, from), lte(journalEntries.businessDate, to),
      past(journalEntries, key, sql`>`)))
    .orderBy(asc(journalEntries.businessDate), asc(journalEntries.postedAt), asc(journalEntries.id)).limit(limit + 1);
  const { page, next } = pageRows(rows, limit, (e) => ({ date: e.date, at: e.at, id: e.id }));
  const lines = page.length === 0 ? [] : await tx.select({ entryId: journalLines.entryId, accountId: journalLines.accountId,
    accountName: accounts.name, partyId: journalLines.partyId, debit: journalLines.debit, credit: journalLines.credit })
    .from(journalLines).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(inArray(journalLines.entryId, page.map((e) => e.id))).orderBy(asc(journalLines.entryId), asc(journalLines.lineNo));
  const byEntry = Map.groupBy(lines, (l) => l.entryId);
  const totals = await netOf(ctx, and(gte(journalLines.businessDate, from), lte(journalLines.businessDate, to)));
  return {
    items: page.map((e) => ({ entryId: e.id, entryNumber: e.number, kind: entryKind.parse(e.kind), businessDate: e.date,
      source: { table: e.table, id: e.sourceId }, reversesEntryId: e.reversesEntryId,
      lines: (byEntry.get(e.id) ?? []).map((l) => ({ accountId: l.accountId, accountName: l.accountName, partyId: l.partyId,
        debit: roundMoney(l.debit), credit: roundMoney(l.credit) })) })),
    next,
    totals: { debit: roundMoney(totals.debit), credit: roundMoney(totals.credit) },
  };
}
