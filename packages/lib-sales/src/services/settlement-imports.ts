// A settlement report upload (RAD-201; ADR-013 §8): the person uploads a card machine's or the store's CSV as a `statement` file and
// asks for it to be booked; the worker reads it outside any transaction, then, in one transaction, books one payout a row (bookPayout)
// or refuses the whole file with every row that is wrong, booking nothing.
//   POST /sales/settlement-imports -> queued -> job: read file (before) -> storeSettlements -> imported | refused
import { after, channelPayouts, salesTx, settlementImports } from '@radcore/db/sales';
import { lockPeriod, refuseIfAnyMatched, reverseEntry } from '@radcore/lib-accounts';
import { dec, fitsUnit, formatDate, idString, type In, type Out } from '@radcore/lib-common';
import { AppError, checkRows, amountCell, dateCell, found, holdTurn, ImportFileError, insertOne, isoMoment, MOMENT_PAGE_KEY, pageRows, principalsOf, cursorOf, readTable, readyFile, today, type BeforeJob, type Ctx,
  type JobContract, type JobMeta, type Table, wrongStatus } from '@radcore/lib-platform';
import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { closeHeldPayout, getSettlementImport, importSettlements, listHeldPayouts, listSettlementImports, undoSettlementImport } from '../contract/settlement-imports.ts';
import { bookPayout } from './shopify-payouts.ts';

type JobIn = { importId: string; key: string; contentType: string };
type Refusal = { row: number; column: string; message: string };

/** Queued by an import's request, run as the person who asked, with bank:reconcile checked again. The key and type come from the
 * file's checked row, never from the browser. */
export const settlementImportJob: JobContract<JobIn> = { name: 'sales.settlement-import', principal: { kind: 'user', perm: 'bank:reconcile' },
  input: z.strictObject({ importId: idString(), key: z.string().min(1).max(200), contentType: z.string().min(1).max(100) }),
  // One retry, so a file that takes the worker down can't crash-loop it; after that the import is refused, never left queued.
  retries: 1, timeoutSeconds: 120 };

const KEEP_REFUSALS = 200;
const refuseWhole = (message: string): Refusal[] => [{ row: 0, column: '', message }];

/** The job's `failed` step: an import whose job failed both attempts is refused as a file that can't be read. */
export async function markSettlementUnreadable(ctx: Ctx, { importId }: JobIn): Promise<void> {
  await salesTx(ctx).update(settlementImports).set({ status: 'refused', refusals: refuseWhole('The file couldn’t be read. Upload it again as a CSV or Excel file.') })
    .where(and(eq(settlementImports.id, importId), eq(settlementImports.status, 'queued')));
}

/** POST /sales/settlement-imports: the import queued for the worker. */
export async function importSettlementsNow(ctx: Ctx, r: In<typeof importSettlements>): Promise<Out<typeof importSettlements>> {
  const file = await readyFile(ctx, 'statement', r.fileId, { wrongKind: ['fileId'] });
  const row = await insertOne(salesTx(ctx).insert(settlementImports).values({ source: r.source, fileId: r.fileId, filename: file.filename }).returning({ id: settlementImports.id }));
  await ctx.jobs.send(settlementImportJob, { importId: row.id, key: file.key, contentType: file.contentType });
  return { id: row.id };
}

type FileRead = { ok: true; table: Table } | { ok: false; message: string };

/** Before the job's transaction: the file read in lib-platform's isolate (ADR-003 §7). A file it can't read is the import's answer; any
 * other failure (S3 down) is retried. */
export const readSettlementFile: BeforeJob<JobIn, FileRead> = async ({ key, contentType }, { files }) => {
  if (contentType === 'application/pdf') return { ok: false, message: 'A PDF can’t be read here: upload the report as a CSV or Excel file.' };
  try {
    return { ok: true, table: await readTable(await files.readFile(key, 'statement')) };
  } catch (e) {
    if (e instanceof ImportFileError) return { ok: false, message: e.message };
    throw e;
  }
};

// To the paise, never rounded: 100.005 would otherwise be booked as 100.01.
const PAISE = 'Write the amount to the paise, such as 1250.50';
const ROW = z.object({
  reference: z.string().trim().min(1, 'Needs a reference').max(40, 'A reference is at most 40 characters'),
  date: dateCell(),
  net: amountCell().refine((v) => fitsUnit(v, 2), PAISE),
  fee: z.string().transform((x) => (x.trim() === '' ? '0' : x)).pipe(amountCell()).refine((v) => fitsUnit(v, 2), PAISE),
});

/** In the job's transaction: every row checked, then every row booked, or the import refused with every row that refused it. A repeated
 * job finds its import no longer queued and changes nothing. A reference already taken is left as it is and counted. */
export async function storeSettlements(ctx: Ctx, { importId }: JobIn, { before }: JobMeta & { before: FileRead }): Promise<void> {
  await lockPeriod(ctx); // the period first, then the import (ADR-006 §1)
  // The period lock is shared, so two workers could each see no clash and both book one file taken as both kinds: one turn for all imports.
  await holdTurn(ctx, 'sales.settlement-imports');
  const tx = salesTx(ctx);
  const [imp] = await tx.select({ source: settlementImports.source }).from(settlementImports)
    .where(and(eq(settlementImports.id, importId), eq(settlementImports.status, 'queued'))).limit(1).for('update');
  if (imp === undefined) return;
  const refused = (refusals: readonly Refusal[]) => tx.update(settlementImports).set({ status: 'refused', refusals: refusals.slice(0, KEEP_REFUSALS) })
    .where(eq(settlementImports.id, importId));
  if (!before.ok) return void await refused(refuseWhole(before.message));
  const read = checkRows({ ...before.table, header: before.table.header.map((h) => h.trim().toLowerCase()) }, ROW);
  const seen = new Set<string>();
  const errors: Refusal[] = read.errors.map((e) => ({ row: e.row, column: e.column, message: e.message }));
  for (const { row, value } of read.rows) {
    if (seen.has(value.reference)) errors.push({ row, column: 'reference', message: `${value.reference} is in the file twice` });
    seen.add(value.reference);
    if (dec(value.net).lt(0) || dec(value.fee).lt(0)) errors.push({ row, column: dec(value.net).lt(0) ? 'net' : 'fee', message: 'An amount can’t be negative' });
  }
  // The same payout (reference, day and net) already taken under the other kind: a wrong pick, which would book the bank twice. The
  // whole file is refused; the first one is undone (undoSettlementImport), then this file is imported as the right kind.
  const source = imp.source === 'card' ? 'card' : 'shopify';
  const other = source === 'card' ? 'shopify' : 'card';
  for (const { row, value } of read.rows) {
    const [clash] = await tx.select({ status: channelPayouts.status }).from(channelPayouts).where(and(eq(channelPayouts.channel, other), eq(channelPayouts.externalId, value.reference),
      eq(channelPayouts.paidOn, value.date), eq(channelPayouts.net, value.net), ne(channelPayouts.status, 'undone'))).limit(1);
    const kind = other === 'card' ? 'a card machine settlement' : 'a Shopify payout';
    if (clash?.status === 'closed') errors.push({ row, column: 'reference', message: `Row ${row} was booked by hand as ${kind}: take it out of the file.` });
    else if (clash !== undefined) errors.push({ row, column: 'reference', message: `${value.reference} on ${formatDate(value.date)} is already taken as ${kind}: undo that import first, or choose the other kind` });
  }
  if (errors.length === 0 && read.rows.length === 0) errors.push(...refuseWhole('The file has no rows'));
  if (errors.length > 0) return void await refused(errors);
  const count = { booked: 0, held: 0, present: 0 };
  for (const { value } of read.rows) count[await bookPayout(ctx, { channel: source, externalId: value.reference, date: value.date, currency: 'INR', net: value.net, fee: value.fee, importId })] += 1;
  await tx.update(settlementImports).set({ status: 'imported', ...count, refusals: [] }).where(eq(settlementImports.id, importId));
}

/** GET /sales/settlement-imports: newest first. */
export async function settlementImportsPage(ctx: Ctx, input: In<typeof listSettlementImports>): Promise<Out<typeof listSettlementImports>> {
  const key = cursorOf(MOMENT_PAGE_KEY, input.after);
  const rows = await salesTx(ctx).select().from(settlementImports).where(after([settlementImports.createdAt, settlementImports.id], key && [key.at, key.id], 'desc'))
    .orderBy(desc(settlementImports.createdAt), desc(settlementImports.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ at: last.createdAt, id: last.id }));
  const who = await principalsOf(ctx, page.map((r) => r.createdBy));
  return { items: page.map((r) => ({ id: r.id, source: r.source === 'card' ? 'card' : 'shopify', filename: r.filename, status: STATUS.parse(r.status),
    booked: r.booked, held: r.held, present: r.present, createdAt: isoMoment(r.createdAt), createdBy: who(r.createdBy) })), next };
}

const STATUS = z.enum(['queued', 'imported', 'refused', 'undone']);
const refusalsOf = z.array(z.object({ row: z.number(), column: z.string(), message: z.string() }));

/** GET /sales/settlement-imports/:id. */
export async function settlementImportById(ctx: Ctx, { id }: In<typeof getSettlementImport>): Promise<Out<typeof getSettlementImport>> {
  const r = await found(salesTx(ctx).select().from(settlementImports).where(eq(settlementImports.id, id)).limit(1), 'There’s no such import');
  return { id: r.id, source: r.source === 'card' ? 'card' : 'shopify', status: STATUS.parse(r.status),
    booked: r.booked, held: r.held, present: r.present, refusals: refusalsOf.parse(r.refusals ?? []), createdAt: isoMoment(r.createdAt) };
}

/** GET /bank/held-payouts (bank:reconcile): the payouts kept held, newest first. */
export async function listHeldPayoutsNow(ctx: Ctx): Promise<Out<typeof listHeldPayouts>> {
  const rows = await salesTx(ctx).select().from(channelPayouts).where(eq(channelPayouts.status, 'held')).orderBy(desc(channelPayouts.createdAt), desc(channelPayouts.id)).limit(200);
  const reasons = z.array(z.object({ code: z.string(), message: z.string() }));
  return { items: rows.map((p) => ({ id: p.id, channel: z.enum(['card', 'shopify']).parse(p.channel), reference: p.externalId, paidOn: p.paidOn, net: p.net, fee: p.fee,
    reasons: reasons.catch([]).parse(p.holdReasons), createdAt: isoMoment(p.createdAt) })) };
}

/** POST /bank/held-payouts/:id/close (bank:reconcile): a held payout the person booked by hand, closed. */
export async function closeHeldPayoutNow(ctx: Ctx, { id, reason }: In<typeof closeHeldPayout>): Promise<Out<typeof closeHeldPayout>> {
  const [p] = await salesTx(ctx).select({ status: channelPayouts.status }).from(channelPayouts).where(eq(channelPayouts.id, id)).for('update');
  if (p === undefined) throw new AppError('not_found', 'There is no such payout');
  if (p.status !== 'held') throw wrongStatus('payout', p.status, 'closed');
  await salesTx(ctx).update(channelPayouts).set({ status: 'closed', decisionReason: reason }).where(eq(channelPayouts.id, id));
  return {};
}

/** POST /sales/settlement-imports/:id/undo: the import undone as a whole, or nothing changed. The period first, then the import, then its
 * payouts by id, then their entries' turns (ADR-006 §1): a bank match takes each entry's turn, so none slips in between the check and the
 * reversals. A payout closed by hand stays as it is, with its reference. */
export async function undoSettlementImportNow(ctx: Ctx, { id, reason }: In<typeof undoSettlementImport>): Promise<Out<typeof undoSettlementImport>> {
  await lockPeriod(ctx);
  const tx = salesTx(ctx);
  const imp = await found(tx.select({ status: settlementImports.status, booked: settlementImports.booked, held: settlementImports.held }).from(settlementImports)
    .where(eq(settlementImports.id, id)).limit(1).for('update'), 'There’s no such import');
  if (imp.status !== 'imported') throw wrongStatus('import', imp.status, 'undone');
  const payouts = await tx.select({ id: channelPayouts.id, status: channelPayouts.status, entryId: channelPayouts.entryId }).from(channelPayouts)
    .where(eq(channelPayouts.importId, id)).orderBy(asc(channelPayouts.id)).for('update');
  // An import made before payouts carried their import can't say what it booked: never "undone" with nothing reversed.
  if (payouts.length !== (imp.booked ?? 0) + (imp.held ?? 0) || payouts.filter((p) => p.status === 'booked').length !== (imp.booked ?? 0)) {
    throw new AppError('undo_unavailable', 'This import was made before imports could be undone, so a manual journal entry has to put it right');
  }
  const entries = payouts.flatMap((p) => (p.status === 'booked' && p.entryId !== null ? [p.entryId] : []));
  await refuseIfAnyMatched(ctx, entries); // nothing is reversed unless every entry is free
  for (const entryId of entries) await reverseEntry(ctx, { entryId, businessDate: today(), reason: `Settlement import undone: ${reason}` });
  await tx.update(channelPayouts).set({ status: 'undone', decisionReason: reason }).where(and(eq(channelPayouts.importId, id), inArray(channelPayouts.status, ['booked', 'held'])));
  await tx.update(settlementImports).set({ status: 'undone', undoReason: reason }).where(eq(settlementImports.id, id));
  return { leftBookedByHand: payouts.filter((p) => p.status === 'closed').length };
}
