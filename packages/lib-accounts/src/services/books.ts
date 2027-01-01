// The chart of accounts and the journal as RAD-86's routes answer them (M2-16's screens; ADR-006 §2, §3). Reads, and
// the engine's own manual journal and reversal: nothing here writes the books except through journal.ts.
import { accounts, accountsTx, after, journalEntries, journalLines, manualJournals } from '@radcore/db/accounts';
import { ACCOUNT_TYPES, CONTROL_KINDS, dec, ENTRY_KINDS, roundMoney, type In, type Out } from '@radcore/lib-common';
import { aboutEach, AppError, awaitingApproval, cursorOf, found, pageRows, principalId, principalsOf, rejectionOf, requestApproval, roleOf, type ApprovalSpec, type Ctx } from '@radcore/lib-platform';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sum } from 'drizzle-orm';
import { z } from 'zod';
import type { createAccount, getJournal, listAccounts, listJournal, listOwnJournalRequests, reverseJournal, setAccount } from '../contract.ts';
import { postJournal } from '../contract.ts';
import { judgeManualJournal, lockPeriod, periodLockRow, postManualJournal, reverseEntry, type Posted } from './journal.ts';
import { refuseIfAnyMatched } from './bank-matching.ts';

/** GET /accounts: every account, by code where it has one, then by name. */
export async function chartOfAccounts(ctx: Ctx): Promise<Out<typeof listAccounts>> {
  const rows = await accountsTx(ctx).select({ id: accounts.id, code: accounts.code, name: accounts.name, systemKey: accounts.systemKey,
    type: accounts.type, controlKind: accounts.controlKind, parentId: accounts.parentId, active: accounts.active }).from(accounts)
    .orderBy(asc(accounts.code), asc(accounts.nameKey), asc(accounts.id));
  return { items: rows.map((a) => ({ ...a, type: z.enum(ACCOUNT_TYPES).parse(a.type),
    controlKind: z.enum(CONTROL_KINDS).parse(a.controlKind), control: a.controlKind !== 'none' })) };
}

/** For the books check (RAD-95, ADR-006 §7): every journal line's debits and credits, as at `asAt` (every line when
 * it's left out). They're equal when the books balance. */
export async function trialBalance(ctx: Ctx, asAt?: string): Promise<{ debit: string; credit: string }> {
  const [row] = await accountsTx(ctx).select({ debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines)
    .where(asAt === undefined ? undefined : lte(journalLines.businessDate, asAt));
  return { debit: row?.debit ?? '0', credit: row?.credit ?? '0' };
}

/** For the books check: Stock in Hand per item and place, debits less credits, as at `asAt` (every line when it's left
 * out). A Stock in Hand line always names both (ck_journal_lines_stock_dims). */
export async function stockInHand(ctx: Ctx, asAt?: string): Promise<{ itemId: string; locationId: string; value: string }[]> {
  const rows = await accountsTx(ctx).select({ itemId: journalLines.itemId, locationId: journalLines.locationId,
    debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines)
    .where(and(eq(journalLines.accountControlKind, 'stock'), asAt === undefined ? undefined : lte(journalLines.businessDate, asAt)))
    .groupBy(journalLines.itemId, journalLines.locationId);
  return rows.map((r) => ({ itemId: r.itemId ?? '', locationId: r.locationId ?? '',
    value: dec(r.debit ?? '0').minus(dec(r.credit ?? '0')).toString() }));
}

/** For the books check (ADR-006 §7): a system account's debits and credits, as at `asAt` (every line when it's left out). */
export async function systemBalance(ctx: Ctx, key: string, asAt?: string): Promise<{ debit: string; credit: string }> {
  const [row] = await accountsTx(ctx).select({ debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(accounts.systemKey, key), asAt === undefined ? undefined : lte(journalLines.businessDate, asAt)));
  return { debit: row?.debit ?? '0', credit: row?.credit ?? '0' };
}

/** For the books check as at a date (ADR-006 §7): each journal entry's business date, by id. */
export async function entryDates(ctx: Ctx, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await accountsTx(ctx).select({ id: journalEntries.id, date: journalEntries.businessDate }).from(journalEntries)
    .where(inArray(journalEntries.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.date]));
}

const constraintOf = (e: unknown) => (e as { cause?: { constraint?: string } }).cause?.constraint;
const codeTaken = () => new AppError('code_taken', 'Another account has this code', [{ path: ['code'], code: 'taken', message: 'Choose another code' }]);

/**
 * PATCH /accounts/:id: an account's code, and switching it off or on (the architect on RAD-86). Switching off reads
 * the balance with the period lock's row held FOR UPDATE, ADR-006 §1's step 1: postings hold it FOR SHARE, so the
 * switch waits for those in flight and none lands between the read and the switch.
 */
export async function changeAccount(ctx: Ctx, { id, code, active }: In<typeof setAccount>): Promise<Out<typeof setAccount>> {
  const tx = accountsTx(ctx);
  if (active === false) await periodLockRow(ctx).for('update');
  const row = await found(tx.select({ systemKey: accounts.systemKey }).from(accounts).where(eq(accounts.id, id)).limit(1), 'There’s no such account');
  if (active === false) {
    if (row.systemKey !== null) throw new AppError('system_account', 'A system account is never switched off');
    const [held] = await tx.select({ debit: sum(journalLines.debit), credit: sum(journalLines.credit) }).from(journalLines)
      .where(eq(journalLines.accountId, id));
    if (!dec(held?.debit ?? '0').eq(dec(held?.credit ?? '0'))) {
      throw new AppError('account_not_empty', 'The account still holds a balance: move it to another account first');
    }
  }
  await tx.update(accounts).set({ ...(code === undefined ? {} : { code }), ...(active === undefined ? {} : { active }) })
    .where(eq(accounts.id, id)).catch((e: unknown) => { throw constraintOf(e) === 'ux_accounts_code' ? codeTaken() : e; });
  return {};
}

/** POST /accounts: an ordinary account of its group's type (the architect on RAD-152). A control account such as Debtors
 * is no group. The name is unique across the chart, whatever its case or spacing, and a code where set. */
export async function addAccount(ctx: Ctx, { name, parentId, code }: In<typeof createAccount>): Promise<Out<typeof createAccount>> {
  const tx = accountsTx(ctx);
  const [parent] = await tx.select({ type: accounts.type, controlKind: accounts.controlKind, active: accounts.active }).from(accounts)
    .where(eq(accounts.id, parentId)).limit(1);
  // A switched-off account is no group either (the auditor on #429).
  if (parent === undefined || parent.controlKind !== 'none' || !parent.active) {
    const message = 'Put the account under a switched-on group, not under a control account such as Debtors';
    throw new AppError('parent_not_group', message, [{ path: ['parentId'], code: 'parent_not_group', message }]);
  }
  const [row] = await tx.insert(accounts).values({ name, type: parent.type, parentId, ...(code === undefined ? {} : { code }) })
    .returning({ id: accounts.id }).catch((e: unknown) => {
      const constraint = constraintOf(e);
      if (constraint === 'ux_accounts_name_key') {
        throw new AppError('duplicate_account', 'The chart already has an account of this name',
          [{ path: ['name'], code: 'taken', message: 'Choose another name' }]);
      }
      throw constraint === 'ux_accounts_code' ? codeTaken() : e;
    });
  return { id: row?.id ?? '' };
}

const entryColumns = {
  id: journalEntries.id, number: journalEntries.number, kind: journalEntries.kind, businessDate: journalEntries.businessDate,
  sourceTable: journalEntries.sourceTable, sourceId: journalEntries.sourceId, reversesEntryId: journalEntries.reversesEntryId,
  reason: journalEntries.reason, postedAt: journalEntries.postedAt, createdBy: journalEntries.createdBy,
};
type EntryRow = { id: string; number: string; kind: string; businessDate: string; sourceTable: string; sourceId: string;
  reversesEntryId: string | null; reason: string | null; postedAt: string; createdBy: string };

/** How to answer each of `rows`: its total, the entry reversing it and who posted it, in one query each per page. */
async function shownOf(ctx: Ctx, rows: readonly EntryRow[]) {
  const tx = accountsTx(ctx);
  const ids = rows.map((r) => r.id);
  const totals = new Map(ids.length === 0 ? [] : (await tx.select({ id: journalLines.entryId, total: sum(journalLines.debit) })
    .from(journalLines).where(inArray(journalLines.entryId, ids)).groupBy(journalLines.entryId)).map((t) => [t.id, t.total]));
  const reversals = new Map(ids.length === 0 ? [] : (await tx.select({ id: journalEntries.id, of: journalEntries.reversesEntryId })
    .from(journalEntries).where(inArray(journalEntries.reversesEntryId, ids))).map((r) => [r.of, r.id]));
  const principal = await principalsOf(ctx, rows.map((r) => r.createdBy));
  return (r: EntryRow) => ({
    id: r.id, number: r.number, businessDate: r.businessDate, kind: z.enum(ENTRY_KINDS).parse(r.kind),
    source: { table: r.sourceTable, id: r.sourceId }, total: roundMoney(totals.get(r.id) ?? '0'),
    reversesEntryId: r.reversesEntryId, reversedBy: reversals.get(r.id) ?? null, postedAt: new Date(r.postedAt).toISOString(),
    postedBy: principal(r.createdBy),
  });
}

/** GET /journal: newest business date first, then number, so a page key is unique and paging never skips or repeats. */
export async function journalPage(ctx: Ctx, input: In<typeof listJournal>): Promise<Out<typeof listJournal>> {
  const key = cursorOf(z.object({ date: z.iso.date(), number: z.string().max(40) }), input.after);
  const { from, to, kind, sourceTable, sourceId } = input.filter;
  const rows = await accountsTx(ctx).select(entryColumns).from(journalEntries)
    .where(and(
      from === undefined ? undefined : gte(journalEntries.businessDate, from),
      to === undefined ? undefined : lte(journalEntries.businessDate, to),
      kind === undefined ? undefined : eq(journalEntries.kind, kind),
      sourceTable === undefined || sourceId === undefined ? undefined
        : and(eq(journalEntries.sourceTable, sourceTable), eq(journalEntries.sourceId, sourceId)),
      after([journalEntries.businessDate, journalEntries.number], key && [key.date, key.number], 'desc'),
    ))
    .orderBy(desc(journalEntries.businessDate), desc(journalEntries.number)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (r) => ({ date: r.businessDate, number: r.number }));
  return { items: page.map(await shownOf(ctx, page)), next };
}

/** GET /journal/:id: the entry, its reason, and its lines with each account's name. */
export async function journalEntryById(ctx: Ctx, { id }: In<typeof getJournal>): Promise<Out<typeof getJournal>> {
  const tx = accountsTx(ctx);
  const row = await found(tx.select(entryColumns).from(journalEntries).where(eq(journalEntries.id, id)).limit(1), 'There’s no such entry');
  const lines = await tx.select({ lineNo: journalLines.lineNo, accountId: journalLines.accountId, name: accounts.name,
    debit: journalLines.debit, credit: journalLines.credit, partyId: journalLines.partyId, itemId: journalLines.itemId,
    locationId: journalLines.locationId }).from(journalLines).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(eq(journalLines.entryId, id)).orderBy(asc(journalLines.lineNo));
  return { ...(await shownOf(ctx, [row]))(row), reason: row.reason,
    lines: lines.map(({ accountId, name, debit, credit, ...l }) => ({ ...l, account: { id: accountId, name },
      debit: roundMoney(debit), credit: roundMoney(credit) })) };
}

/** A waiting journal as it's approved: its lines as the route took them, each an account and a debit or a credit. */
type Waiting = { businessDate: string; reason: string; lines: { [key: string]: string }[] };
const manualEntry = (j: In<typeof postJournal>) => ({ businessDate: j.businessDate, reason: j.reason, lines: j.lines.map((l) => ({
  account: { id: l.accountId }, ...(l.debit === undefined ? {} : { debit: l.debit }), ...(l.credit === undefined ? {} : { credit: l.credit }),
})) });

/** POST /journal: a manual journal, through the engine (ordinary accounts only, balanced, in an open period). A person's
 * waits for another's approval; the built-in Owner's posts at once (D-106). */
export async function postManual(ctx: Ctx, j: In<typeof postJournal>): Promise<Out<typeof postJournal>> {
  if (ctx.principal.kind !== 'user' || await roleOf(ctx, principalId(ctx.principal)) === 'owner') {
    return { ...(await postManualJournal(ctx, manualEntry(j))), status: 'posted' };
  }
  await judgeManualJournal(ctx, manualEntry(j));
  const [row] = await accountsTx(ctx).insert(manualJournals).values({ businessDate: j.businessDate, reason: j.reason, lines: j.lines })
    .returning({ id: manualJournals.id });
  if (row === undefined) throw new Error('the manual journal was not stored');
  await requestApproval(ctx, manualJournalSpec, row.id);
  return { id: row.id, status: 'pending_approval', number: null };
}

/** A waiting journal's amount: its debits. */
const amountOf = (v: Waiting) => roundMoney(v.lines.reduce((total, l) => total.plus(l['debit'] ?? '0'), dec('0')));

/** GET /journal-requests: the caller's own unposted journals, each waiting or refused with why.
 * shortcut: the newest 50, refused ones included; give refusals a way to be cleared if they crowd the list. */
export async function ownJournalRequests(ctx: Ctx): Promise<Out<typeof listOwnJournalRequests>> {
  const rows = await accountsTx(ctx).select().from(manualJournals)
    .where(and(isNull(manualJournals.appliedAt), eq(manualJournals.createdBy, principalId(ctx.principal))))
    .orderBy(desc(manualJournals.createdAt)).limit(50);
  const waiting = await awaitingApproval(ctx, manualJournalSpec, rows.map((r) => r.id));
  const items = await Promise.all(rows.map(async (r) => ({ id: r.id, businessDate: r.businessDate, reason: r.reason,
    amount: amountOf({ ...r, lines: r.lines as Waiting['lines'] }),
    rejection: waiting.has(r.id) ? null : await rejectionOf(ctx, manualJournalSpec, r.id) })));
  return { items };
}

/** A waiting manual journal's approval: it posts as it was asked. A refused one stays unposted. */
export const manualJournalSpec: ApprovalSpec<Waiting> = {
  kind: 'manual-journal',
  table: 'manual_journals',
  async version(ctx, id, { forUpdate }) {
    const q = accountsTx(ctx).select().from(manualJournals).where(eq(manualJournals.id, id)).limit(1);
    const [r] = forUpdate ? await q.for('update') : await q;
    return r === undefined ? null : { businessDate: r.businessDate, reason: r.reason, lines: r.lines as Waiting['lines'] };
  },
  async about(ctx, rows) {
    return ctx.can('journal:read') ? aboutEach(rows, true, (v) => ({ date: v.businessDate, note: v.reason, why: [],
      amount: amountOf(v) })) : new Map();
  },
  lockFirst: async (ctx) => { await lockPeriod(ctx); },
  async approved(ctx, id) {
    const j = await manualJournalSpec.version(ctx, id, { forUpdate: true });
    if (j === null) throw new AppError('not_found', 'There’s no such journal');
    // Read back through the route's own schema.
    await postManualJournal(ctx, manualEntry(postJournal.input.parse(j)), id);
    await accountsTx(ctx).update(manualJournals).set({ appliedAt: new Date() }).where(eq(manualJournals.id, id));
  },
};

/** POST /journal/:id/reverse: the engine's reversal of a manual journal, dated `businessDate`, with the reason. A
 * document's entry is reversed by cancelling the document (ADR-006 §3), which keeps the two in step: reversed here, the
 * document would stay posted and its own cancel would then fail (the auditor on #207). */
export async function reverseJournalEntry(ctx: Ctx, r: In<typeof reverseJournal>): Promise<Posted> {
  const entry = await found(accountsTx(ctx).select({ kind: journalEntries.kind }).from(journalEntries).where(eq(journalEntries.id, r.id)).limit(1),
    'There’s no such entry');
  if (entry.kind !== 'manual') {
    throw new AppError('reverse_through_document', 'This entry belongs to a document: cancel the document to reverse it');
  }
  // A manual journal on a bank account may be matched (ADR-009 §12): unmatch first.
  await refuseIfAnyMatched(ctx, [r.id]); // takes the entry's turn first, as a bank match does
  return reverseEntry(ctx, { entryId: r.id, businessDate: r.businessDate, reason: r.reason });
}
