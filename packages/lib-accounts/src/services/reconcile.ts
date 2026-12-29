// The parallel month's daily compare (M5-18, RAD-167; ADR-009 §14; GL-118 to GL-139): queued by the API, run in the
// worker, read back by day.
import { accountsTx, after, reconciliationDays, reconciliationRuns } from '@radcore/db/accounts';
import { idString, momentString, type In, type Out } from '@radcore/lib-common';
import { AppError, cursorOf, found, ImportFileError, pageRows, principalsOf, readTable, readyFile, today, wrongStatus, type Ctx, type FileStore,
  type Table } from '@radcore/lib-platform';
import { and, asc, count, desc, eq, gte, inArray, isNull, lte, ne } from 'drizzle-orm';
import { z } from 'zod';
import { DAY_STATUSES, DOCUMENT_ISSUES, FIGURES, RECONCILIATION_FILES, type compareDayContract, type getDayContract, type listDaysContract,
  type listFiguresContract } from '../contract-reconciliation.ts';
import { compareDay, norm, type Row } from '../rules/reconcile.ts';
import { radcoreDay } from './reconcile-radcore.ts';
import { vyaparDay, type FileKind, type FileProblem } from './reconcile-files.ts';

/** The compare's job (ADR-001 §8): the worker's job file wires it to reconcileDay, its files read before the transaction.
 * shortcut: a write can't be REPEATABLE READ, so an entry posted while it runs may show in one figure and not another;
 * compare again. Read in a snapshot and save apart if it ever matters. */
export const reconcileDayContract = {
  name: 'accounts.reconcile-day',
  input: z.strictObject({ date: z.iso.date(), runId: idString(), keys: z.record(z.enum(RECONCILIATION_FILES), z.string().min(1).max(200)) }),
  principal: { kind: 'user', perm: 'migration:write' },
  tx: { readOnly: false, isolation: 'read committed', statementTimeoutMs: 120_000 }, retries: 1, timeoutSeconds: 600,
} as const;
type JobIn = z.output<typeof reconcileDayContract.input>;
type Read = { ok: true; tables: Record<FileKind, Table> } | { ok: false; problems: FileProblem[] };

/** POST /reconciliation/compare: the day queued; its earlier rows stay until this run compares. */
export async function compareDayNow(ctx: Ctx, { date, files }: In<typeof compareDayContract>): Promise<Out<typeof compareDayContract>> {
  if (date > today()) throw new AppError('date_in_future', 'That day hasn’t come yet');
  const keys: [FileKind, string][] = [];
  for (const k of RECONCILIATION_FILES) keys.push([k, (await readyFile(ctx, 'import', files[k], { wrongKind: ['files', k], named: true })).key]);
  const run = { status: 'queued', runId: crypto.randomUUID(), problems: [] };
  const d = reconciliationDays;
  // A signed day is left as it is, judged in the upsert so a signature at the same moment isn't overwritten.
  const queued = await accountsTx(ctx).insert(d).values({ businessDate: date, ...run })
    .onConflictDoUpdate({ target: d.businessDate, set: { ...run, reconciledAt: null, reconciledBy: null }, setWhere: isNull(d.signedAt) })
    .returning({ id: d.id });
  if (queued.length === 0) throw wrongStatus('day', 'signed', 'compared again');
  await ctx.jobs.send(reconcileDayContract, { date, runId: run.runId, keys: Object.fromEntries(keys) as Record<FileKind, string> });
  return { date };
}

const sameRow = (r: { figure: string; name: string; issue: string | null; vyapar: string | null; radcore: string | null }) =>
  [r.figure, norm(r.name), r.issue, r.vyapar === null ? null : Number(r.vyapar), r.radcore === null ? null : Number(r.radcore)].join('\n');

/** The day's rows replaced; a row found again unchanged keeps the reason written for it. */
async function save(ctx: Ctx, date: string, rows: readonly Row[]): Promise<void> {
  const tx = accountsTx(ctx);
  const t = reconciliationRuns;
  const old = await tx.select().from(t).where(eq(t.businessDate, date));
  const reasons = new Map(old.map((r) => [sameRow(r), r.reason]));
  await tx.delete(t).where(eq(t.businessDate, date));
  // In pieces, so a month's parties don't pass the driver's parameter limit.
  for (let i = 0; i < rows.length; i += 500) {
    await tx.insert(t).values(rows.slice(i, i + 500).map((r) => ({ ...r, name: r.name.slice(0, 300), businessDate: date,
      reason: (r.needsReason ? reasons.get(sameRow(r)) : null) ?? r.reason })));
  }
}

/** The job: the day's files already read, compared and saved; a run queued since replaces this one. Run a second time it
 * finds the day no longer queued, and may by then be marked or signed. */
export async function reconcileDay(ctx: Ctx, { date, runId }: JobIn, { before }: { before: Read }): Promise<void> {
  const d = reconciliationDays;
  const [day] = await accountsTx(ctx).select({ runId: d.runId, status: d.status }).from(d).where(eq(d.businessDate, date)).for('update');
  if (day?.runId !== runId || day.status !== 'queued') return;
  const vyapar = before.ok ? vyaparDay(before.tables, date) : undefined;
  const problems = !before.ok ? before.problems : vyapar?.problems ?? [];
  // A refused upload keeps the last compare's rows and their reasons.
  if (vyapar === undefined || problems.length > 0) {
    await accountsTx(ctx).update(d).set({ status: 'refused', problems: problems.slice(0, 200) }).where(eq(d.businessDate, date));
    return;
  }
  const named = vyapar.side.figures.filter((f) => f.figure === 'balance').map((f) => f.name);
  await save(ctx, date, compareDay(vyapar.side, await radcoreDay(ctx, date, named), date));
  await accountsTx(ctx).update(d).set({ status: 'compared', problems: [], comparedAt: new Date() }).where(eq(d.businessDate, date));
}

/** The six files, read outside the job's transaction, each parsed in the isolate (ADR-003 §7). */
export async function readDayFiles({ keys }: JobIn, { files }: { files: FileStore }): Promise<Read> {
  const tables: Partial<Record<FileKind, Table>> = {};
  const problems: FileProblem[] = [];
  for (const kind of RECONCILIATION_FILES) {
    try {
      tables[kind] = await readTable(await files.readFile(keys[kind] ?? '', 'import'));
    } catch (e) {
      if (!(e instanceof ImportFileError)) throw e;
      problems.push({ file: kind, row: 0, column: '', message: e.message });
    }
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, tables: tables as Record<FileKind, Table> };
}

/** A run that failed for good is refused, never left queued. */
export async function markDayRefused(ctx: Ctx, { date, runId }: JobIn): Promise<void> {
  const d = reconciliationDays;
  await accountsTx(ctx).update(d).set({ status: 'refused',
    problems: [{ file: '', row: 0, column: '', message: 'The day couldn’t be compared. Check the files open, then upload them again.' }] })
    .where(and(eq(d.businessDate, date), eq(d.runId, runId), eq(d.status, 'queued')));
}

const moment = (at: Date | null) => (at === null ? null : momentString().parse(at.toISOString()));
type Signoff = Pick<typeof reconciliationDays.$inferSelect, 'reconciledAt' | 'reconciledBy' | 'signedAt' | 'signedBy'>;
const signoff = (d: Signoff, who: Awaited<ReturnType<typeof principalsOf>>) => ({
  reconciledAt: moment(d.reconciledAt), reconciledBy: d.reconciledBy === null ? null : who(d.reconciledBy),
  signedAt: moment(d.signedAt), signedBy: d.signedBy === null ? null : who(d.signedBy),
});

const status = z.enum(DAY_STATUSES);
const issue = z.enum(DOCUMENT_ISSUES).nullable();
const PROBLEMS = z.array(z.object({ file: z.string(), row: z.number(), column: z.string(), message: z.string() }));
// numeric(18,3) as the database writes it, without its trailing zeros.
const plain = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);

type Stored = typeof reconciliationRuns.$inferSelect;
const COSTS = /^(document\.)?(purchases|purchase_returns|stock\.value)(\.|$)/;
/** A row as answered: a cost's values and detail masked without cost:read. */
function shown(ctx: Ctx, r: Stored) {
  const hidden = COSTS.test(r.figure) && !ctx.shows('cost');
  const value = (v: string) => (hidden ? { masked: '••••••' } : plain(v));
  return { id: r.id, figure: z.enum(FIGURES).parse(r.figure), name: r.name, issue: issue.parse(r.issue), detail: hidden ? null : r.detail,
    vyapar: r.vyapar === null ? null : value(r.vyapar), radcore: r.radcore === null ? null : value(r.radcore), difference: value(r.difference),
    reason: r.reason, needsReason: r.needsReason };
}

/** GET /reconciliation/days/:date. */
export async function dayByDate(ctx: Ctx, { date }: In<typeof getDayContract>): Promise<Out<typeof getDayContract>> {
  const tx = accountsTx(ctx);
  const day = await found(tx.select().from(reconciliationDays).where(eq(reconciliationDays.businessDate, date)), 'That day hasn’t been compared');
  const t = reconciliationRuns;
  const needing = and(eq(t.businessDate, date), eq(t.needsReason, true));
  const [differences] = await tx.select({ n: count() }).from(t).where(needing);
  const [unexplained] = await tx.select({ n: count() }).from(t).where(and(needing, isNull(t.reason)));
  const [stock] = await tx.select().from(t).where(and(eq(t.businessDate, date), eq(t.figure, 'stock.value')));
  const who = await principalsOf(ctx, [day.reconciledBy ?? '', day.signedBy ?? '']);
  return { date, status: status.parse(day.status), comparedAt: moment(day.comparedAt),
    problems: PROBLEMS.parse(day.problems), differences: differences?.n ?? 0, unexplained: unexplained?.n ?? 0,
    stockValue: stock === undefined ? null : shown(ctx, stock), ...signoff(day, who) };
}

const FIGURE_CURSOR = z.object({ figure: z.string().max(40), name: z.string().max(300), id: idString() });

/** GET /reconciliation/days/:date/figures: by figure, then name. */
export async function figuresPage(ctx: Ctx, { date, filter, after: cursor, limit }: In<typeof listFiguresContract>): Promise<Out<typeof listFiguresContract>> {
  const t = reconciliationRuns;
  const key = cursorOf(FIGURE_CURSOR, cursor);
  const rows = await accountsTx(ctx).select().from(t).where(and(eq(t.businessDate, date), ne(t.figure, 'stock.value'),
    ...(filter.unexplained === true ? [eq(t.needsReason, true), isNull(t.reason)] : []),
    after([t.figure, t.name, t.id], key && [key.figure, key.name, key.id], 'asc')))
    .orderBy(asc(t.figure), asc(t.name), asc(t.id)).limit(limit + 1);
  const { page, next } = pageRows(rows, limit, (r) => ({ figure: r.figure, name: r.name, id: r.id }));
  return { items: page.map((r) => shown(ctx, r)), next };
}

const CURSOR = z.object({ date: z.iso.date() });

/** GET /reconciliation/days: newest first. */
export async function daysPage(ctx: Ctx, { filter: { from, to }, after: cursor, limit }: In<typeof listDaysContract>): Promise<Out<typeof listDaysContract>> {
  const tx = accountsTx(ctx);
  const d = reconciliationDays;
  const key = cursorOf(CURSOR, cursor);
  const rows = await tx.select({ date: d.businessDate, status: d.status, comparedAt: d.comparedAt, reconciledAt: d.reconciledAt, reconciledBy: d.reconciledBy,
    signedAt: d.signedAt, signedBy: d.signedBy }).from(d)
    .where(and(from === undefined ? undefined : gte(d.businessDate, from), to === undefined ? undefined : lte(d.businessDate, to),
      after([d.businessDate], key && [key.date], 'desc')))
    .orderBy(desc(d.businessDate)).limit(limit + 1);
  const { page, next } = pageRows(rows, limit, (r) => ({ date: r.date }));
  const t = reconciliationRuns;
  const needing = page.length === 0 ? [] : await tx.select({ date: t.businessDate, n: count(), explained: count(t.reason) }).from(t)
    .where(and(inArray(t.businessDate, page.map((p) => p.date)), eq(t.needsReason, true))).groupBy(t.businessDate);
  const who = await principalsOf(ctx, page.flatMap((p) => [p.reconciledBy ?? '', p.signedBy ?? '']));
  return { items: page.map((p) => {
    const mine = needing.find((n) => n.date === p.date);
    return { date: p.date, status: status.parse(p.status), comparedAt: moment(p.comparedAt), differences: mine?.n ?? 0, unexplained: (mine?.n ?? 0) - (mine?.explained ?? 0), ...signoff(p, who) };
  }), next };
}
