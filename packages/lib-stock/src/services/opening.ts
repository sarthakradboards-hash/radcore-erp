// Step 3 of moving from Vyapar (M5-16, RAD-162; ADR-009 §14): the opening stock, from a sheet with one row per item and
// place (a serialised item may take a row for each value it was bought at: D-105), once the items are committed and the cut-over date is set. A commit makes an opening-balances document dated
// the day before the cut-over and asks a second person to approve it (RC-038, GL-056); approving posts it, numbered OB:
// each line comes in at its agreed value (CA-27), in a batch named by that number (ADR-006 §4a), a serialised item's
// units with it (§5, RA007), then one opening entry, Dr Stock in Hand, Cr Opening Balance Equity. A rejection ends the
// document and undoes the step's commit, so the same file can be imported again.
// shortcut: opening stock comes in at any active place; refuse a kind (in transit, job work) if one proves wrong.
import {
  after, items, locations, openingBalanceLines, openingBalances, stockTx, units, unitsOfMeasure,
} from '@radcore/db/stock';
import { asQuantity, dec, type In, type Money, type Out, quantityString, roundMoney, roundRate, skuString } from '@radcore/lib-common';
import { CUT_OVER_DATE, OPENING_CLOSED_ON, holdPeriod, JOURNAL_SERIES, lockPeriod, OPENING_SERIES, postEntry, type JournalLine } from '@radcore/lib-accounts';
import {
  amountCell, AppError, type ApprovalSpec, type Ctx, cursorOf, found, holdSeries, insertOne, importOf, type ImportRow, isoMoment, MOMENT_PAGE_KEY,
  nextNumber, pageRows, principalId, principalsOf, requestApproval, type RowError, uncommitImport, versionHash, aboutEach } from '@radcore/lib-platform';
import { and, asc, count, desc, eq, gt, inArray, sum } from 'drizzle-orm';
import { z } from 'zod';
import type { getOpeningBalance, listOpeningBalanceLines, listOpeningBalances } from '../contract/opening.ts';
import { vyaparOpeningBalancesContract, vyaparOpeningStockContract } from '../contract/opening.ts';
import { holdStock, postStock } from '../engine/stock.ts';
import { chassisKey, otherSpellings, serialKey, spelledOtherwise } from '../engine/units.ts';
import { quantityFits } from '../rules/quantity.ts';
import { balanceLines, balanceTotals, BalancesRow, checkBalances, LINE_KEY, postBalances, writeBalances } from './opening-balances.ts';
import { openingDate, openingGate } from './opening-gate.ts';

// Each kind's import step, whose commit a rejection undoes.
const STEP = { stock: vyaparOpeningStockContract.step, balances: vyaparOpeningBalancesContract.step } as const;

// A list of serial or chassis numbers in one cell, ";" between them: printable ASCII, as the units table keeps them.
const numbers = (max: number) => z.string().transform((v) => v.split(';').map((s) => s.trim()).filter((s) => s !== ''))
  .pipe(z.array(z.string().max(max).regex(/^[ -~]+$/, 'Use letters, digits and symbols only')));

/** An opening stock sheet's row, by its column names. */
const Row = z.object({
  'SKU': z.string().trim().pipe(skuString()),
  'Place': z.string().trim().min(1, 'Name the place by its code').max(20),
  'Quantity': z.string().trim().regex(/^[0-9]+(\.[0-9]{1,3})?$/, 'Write the quantity, such as 4 or 2.5'),
  // The agreed value of the whole line, in rupees and paise.
  'Value': amountCell().refine((v) => !v.startsWith('-'), 'A value isn’t below nothing')
    .refine((v) => /^-?[0-9]+(\.[0-9]{1,2})?$/.test(v), 'Write the value to the paise, such as 52000.50'),
  'Serials': numbers(60),
  'Chassis': numbers(40),
});
type StockRow = z.output<typeof Row>;

type Item = { id: string; serialised: boolean; hasChassis: boolean; active: boolean; decimals: number };
type Place = { id: string; active: boolean; kind: string };
/** The sheet's items by SKU key and places by code key. */
async function namesOf(ctx: Ctx, rows: readonly ImportRow<StockRow>[]) {
  const tx = stockTx(ctx);
  const skus = [...new Set(rows.map((r) => r.value['SKU'].toUpperCase()))];
  const codes = [...new Set(rows.map((r) => r.value['Place'].toUpperCase()))];
  const found = skus.length === 0 ? [] : await tx.select({ key: items.skuKey, id: items.id, serialised: items.serialised, hasChassis: items.hasChassis,
    active: items.active, decimals: unitsOfMeasure.decimals }).from(items).innerJoin(unitsOfMeasure, eq(unitsOfMeasure.code, items.unit))
    .where(inArray(items.skuKey, skus));
  const places = codes.length === 0 ? [] : await tx.select({ key: locations.codeKey, id: locations.id, active: locations.active, kind: locations.kind }).from(locations)
    .where(inArray(locations.codeKey, codes));
  return { items: new Map<string, Item>(found.map((i) => [i.key, i])), places: new Map<string, Place>(places.map((p) => [p.key, p])) };
}

type Line = { row: number; item: Item; placeId: string; serials: readonly string[]; chassis: readonly string[] };
/** The serials and chassis numbers units already hold: a serial per item, a chassis anywhere. */
async function takenUnits(ctx: Ctx, lines: readonly Line[]) {
  const tx = stockTx(ctx);
  const itemIds = [...new Set(lines.filter((l) => l.serials.length > 0).map((l) => l.item.id))];
  const chassis = lines.flatMap((l) => l.chassis.map(chassisKey));
  const serials = itemIds.length === 0 ? [] : await tx.select({ itemId: units.itemId, key: units.serialKey }).from(units)
    .where(and(inArray(units.itemId, itemIds), inArray(units.serialKey, lines.flatMap((l) => l.serials.map(serialKey)))));
  const chassisTaken = chassis.length === 0 ? [] : await tx.select({ key: units.chassisKey }).from(units).where(inArray(units.chassisKey, chassis));
  return { serials: new Set(serials.map((s) => `${s.itemId} ${s.key}`)), chassis: new Set(chassisTaken.map((c) => c.key)) };
}

/** Each line's units against its item and the units there are, and an item without serials at a place once: each a problem by column. */
async function unitProblems(ctx: Ctx, lines: readonly (Line & { qty: string })[]): Promise<RowError[]> {
  const taken = await takenUnits(ctx, lines);
  const spelled = await otherSpellings(ctx, lines.flatMap((l) => l.serials.map((serialNo) => ({ itemId: l.item.id, serialNo }))));
  const seen = { places: new Set<string>(), serials: new Set<string>(), chassis: new Set<string>() };
  return lines.flatMap(({ row, item, placeId, serials, chassis, qty }) => {
    const out: RowError[] = [];
    const place = `${item.id} ${placeId}`;
    // A serialised item repeats a place, one row per value: each unit opens at its own row's (D-105).
    if (!item.serialised && seen.places.has(place)) out.push({ row, column: 'Place', message: 'This item is at this place on another row: give it one row' });
    seen.places.add(place);
    if (!item.serialised && serials.length > 0) out.push({ row, column: 'Serials', message: 'This item has no serial numbers: leave it blank' });
    if (item.serialised && !dec(qty).eq(serials.length)) {
      out.push({ row, column: 'Serials', message: `Name a serial for each of the ${asQuantity(qty)} units, separated by ;` });
    }
    for (const s of serials) {
      const [k, bare, as] = [`${item.id} ${serialKey(s)}`, `${item.id} ${chassisKey(s)}`, spelled(item.id, s)];
      if (taken.serials.has(k) || seen.serials.has(bare)) {
        out.push({ row, column: 'Serials', message: taken.serials.has(k) ? `A unit of this item already has serial ${s}` : `Serial ${s} is on this item twice` });
      } else if (as !== undefined) out.push({ row, column: 'Serials', message: spelledOtherwise(as) });
      seen.serials.add(bare);
    }
    if (!item.hasChassis && chassis.length > 0) out.push({ row, column: 'Chassis', message: 'This item keeps no chassis numbers: leave it blank' });
    if (item.hasChassis && chassis.length !== serials.length) {
      out.push({ row, column: 'Chassis', message: 'Give a chassis number for each serial, in the same order' });
    }
    for (const c of chassis) {
      const k = chassisKey(c);
      if (taken.chassis.has(k) || seen.chassis.has(k)) {
        out.push({ row, column: 'Chassis', message: taken.chassis.has(k) ? `A unit already has chassis ${c}` : `Chassis ${c} is on the sheet twice` });
      }
      seen.chassis.add(k);
    }
    return out;
  });
}

/** Each row's item and place there and in use, its quantity in its unit's places, and its units (unitProblems). */
async function check(ctx: Ctx, rows: readonly ImportRow<StockRow>[]): Promise<RowError[]> {
  const names = await namesOf(ctx, rows);
  const problems: RowError[] = [];
  const lines: (Line & { qty: string })[] = [];
  for (const { row, value: v } of rows) {
    const item = names.items.get(v['SKU'].toUpperCase());
    const place = names.places.get(v['Place'].toUpperCase());
    if (item === undefined) problems.push({ row, column: 'SKU', message: 'There’s no item with this SKU: import the items first' });
    else if (!item.active) problems.push({ row, column: 'SKU', message: 'This item is switched off' });
    if (place === undefined) problems.push({ row, column: 'Place', message: 'There’s no place with this code' });
    else if (!place.active) problems.push({ row, column: 'Place', message: 'This place is switched off' });
    else if (place.kind === 'service_bay') problems.push({ row, column: 'Place', message: 'A service bay holds only the parts fitted to a job' });
    if (dec(v['Quantity']).lte(0)) problems.push({ row, column: 'Quantity', message: 'A quantity is above nothing' });
    else if (item !== undefined && !quantityFits(v['Quantity'], item.decimals)) {
      problems.push({ row, column: 'Quantity', message: `This item counts in ${item.decimals === 0 ? 'whole units' : `up to ${String(item.decimals)} places`}` });
    }
    if (item !== undefined && place !== undefined) lines.push({ row, item, placeId: place.id, serials: v['Serials'], chassis: v['Chassis'], qty: v['Quantity'] });
  }
  return [...problems, ...await unitProblems(ctx, lines)].toSorted((a, b) => a.row - b.row);
}

/** The opening stock document, its lines as the file gave them, and its request for approval. */
async function write(ctx: Ctx, rows: readonly ImportRow<StockRow>[]): Promise<void> {
  const names = await namesOf(ctx, rows);
  const tx = stockTx(ctx);
  const doc = await insertOne(tx.insert(openingBalances).values({ kind: 'stock', businessDate: openingDate(ctx) }).returning({ id: openingBalances.id }));
  const lines = rows.map(({ value: v }, n) => {
    const item = names.items.get(v['SKU'].toUpperCase());
    const place = names.places.get(v['Place'].toUpperCase());
    if (item === undefined || place === undefined) throw new Error('A checked row lost its item or place');
    return { openingId: doc.id, lineNo: n + 1, itemId: item.id, locationId: place.id, qty: quantityString().parse(v['Quantity']),
      value: roundMoney(v['Value']), units: v['Serials'].map((serialNo, i) => ({ serialNo, chassisNo: v['Chassis'][i] ?? null })) };
  });
  for (let i = 0; i < lines.length; i += 1000) await tx.insert(openingBalanceLines).values(lines.slice(i, i + 1000));
  await requestApproval(ctx, openingApprovalSpec, doc.id);
}

/** The opening stock step, after the items, for the API's routes and the worker's import job. */
export const vyaparOpeningStock = importOf(vyaparOpeningStockContract, Row, { check, write, open: (ctx) => openingGate(ctx, 'stock'),
  after: 'sales.vyapar-items' });

/** The account balances step (./opening-balances.ts), after the opening stock: its commit asks for this approval too. */
export const vyaparOpeningBalances = importOf(vyaparOpeningBalancesContract, BalancesRow, { check: checkBalances,
  write: async (ctx, rows) => { await requestApproval(ctx, openingApprovalSpec, await writeBalances(ctx, rows)); },
  open: (ctx) => openingGate(ctx, 'balances'), after: vyaparOpeningStockContract.step });

const unitsOf = z.array(z.object({ serialNo: z.string(), chassisNo: z.string().nullable() }));
/** A document's lines as posting reads them, with what checking them again needs. */
async function postingLines(ctx: Ctx, id: string) {
  const rows = await stockTx(ctx).select({ id: openingBalanceLines.id, lineNo: openingBalanceLines.lineNo, itemId: items.id, serialised: items.serialised,
    hasChassis: items.hasChassis, itemActive: items.active, decimals: unitsOfMeasure.decimals, locationId: locations.id, placeActive: locations.active,
    qty: openingBalanceLines.qty, value: openingBalanceLines.value, units: openingBalanceLines.units }).from(openingBalanceLines)
    .innerJoin(items, eq(items.id, openingBalanceLines.itemId)).innerJoin(unitsOfMeasure, eq(unitsOfMeasure.code, items.unit))
    .innerJoin(locations, eq(locations.id, openingBalanceLines.locationId))
    .where(eq(openingBalanceLines.openingId, id)).orderBy(asc(openingBalanceLines.lineNo));
  return rows.map((r) => ({ ...r, units: unitsOf.parse(r.units) }));
}

/** Its lines judged again as it posts: an item or place switched off, or a serial or chassis number taken, since the import. */
async function stillFits(ctx: Ctx, lines: Awaited<ReturnType<typeof postingLines>>): Promise<void> {
  const off = lines.find((l) => !l.itemActive || !l.placeActive);
  if (off !== undefined) throw new AppError('opening_changed', `Line ${String(off.lineNo)}’s ${off.itemActive ? 'place' : 'item'} was switched off since the import: reject this and import it again`);
  const problems = await unitProblems(ctx, lines.map((l) => ({ row: l.lineNo, placeId: l.locationId, qty: l.qty,
    item: { id: l.itemId, serialised: l.serialised, hasChassis: l.hasChassis, active: l.itemActive, decimals: l.decimals },
    serials: l.units.map((u) => u.serialNo), chassis: l.units.flatMap((u) => (u.chassisNo === null ? [] : [u.chassisNo])) })));
  const first = problems[0];
  if (first !== undefined) throw new AppError('opening_changed', `Line ${String(first.row)}: ${first.message}. Reject this and import it again`);
}

/** Posts an approved opening stock: its stock, then the journal's and OB's turns, then its number, which names the
 * batches its stock comes in (ADR-006 §1 for a batch-naming document), then the movements and the opening entry. Its
 * row is locked and judged a draft by the approval's approved(). */
async function postOpening(ctx: Ctx, id: string, businessDate: string): Promise<void> {
  if (!ctx.can('cost:read')) throw new AppError('cost_hidden', 'You can’t approve opening stock: its values would be hidden from you. Ask an admin if you need to.');
  await holdPeriod(ctx, businessDate);
  const lines = await postingLines(ctx, id);
  await stillFits(ctx, lines);
  await holdStock(ctx, lines.map((l) => ({ itemId: l.itemId, locationId: l.locationId, serials: l.units.map((u) => u.serialNo) })));
  await holdSeries(ctx, [JOURNAL_SERIES, OPENING_SERIES]);
  const number = await nextNumber(ctx, OPENING_SERIES, businessDate);
  const moved = await postStock(ctx, { sourceTable: 'opening_balances', sourceId: id, businessDate,
    ins: lines.map((l) => ({ itemId: l.itemId, locationId: l.locationId, sourceLineId: l.id, qty: quantityString().parse(l.qty),
      rate: roundRate(dec(l.value).div(dec(l.qty))), value: roundMoney(l.value), batches: [{ batchNo: number, qty: quantityString().parse(l.qty) }],
      units: l.units.map((u) => ({ serialNo: u.serialNo, batchNo: number, ...(u.chassisNo === null ? {} : { chassisNo: u.chassisNo }) })),
      unitEvent: 'received' as const })) });
  const stock: JournalLine[] = moved.filter((m) => !dec(m.value).isZero())
    .map((m) => ({ account: { system: 'stock' }, itemId: m.itemId, locationId: m.locationId, debit: m.value }));
  const total = roundMoney(moved.reduce((t, m) => t.plus(dec(m.value)), dec('0')));
  const entry = stock.length === 0 ? null : await postEntry(ctx, { kind: 'opening', businessDate,
    source: { table: 'opening_balances', id }, lines: [...stock, { account: { system: 'opening_equity' }, credit: total }] });
  await stockTx(ctx).update(openingBalances).set({ status: 'posted', number, postedEntryId: entry?.id ?? null, decidedAt: new Date(),
    decidedBy: principalId(ctx.principal) }).where(eq(openingBalances.id, id));
}

/** What approving one approves: its kind and date, how many lines, and a digest of the lines themselves. The same
 * whoever reads it, and holding no value: the approval read isn't masked, and a value is a cost (RAD-89). The screen
 * shows the values from GET /opening-balances/:id, masked without cost:read (ui-2 on PR 4). */
type OpeningVersion = { kind: string; businessDate: string; lines: number; digest: string };
async function totalsOf(ctx: Ctx, ids: readonly string[]): Promise<Map<string, { lines: number; value: Money }>> {
  if (ids.length === 0) return new Map();
  const rows = await stockTx(ctx).select({ id: openingBalanceLines.openingId, lines: count(), value: sum(openingBalanceLines.value) })
    .from(openingBalanceLines).where(inArray(openingBalanceLines.openingId, [...ids])).groupBy(openingBalanceLines.openingId);
  return new Map(rows.map((r) => [r.id, { lines: r.lines, value: roundMoney(r.value ?? '0') }]));
}

/** The opening balances' approval (RAD-38): approving posts, rejecting ends it and undoes its step's commit. */
export const openingApprovalSpec: ApprovalSpec<OpeningVersion> = {
  kind: 'opening-balances',
  table: 'opening_balances',
  parts: ['opening_balance_lines', 'opening_balance_accounts'],
  async about(ctx, rows) {
    return ctx.can('reports:read') ? aboutEach(rows, true, (v) => ({ date: v.businessDate, why: [{ code: v.kind, amount: null }] })) : new Map();
  },
  lockFirst: async (ctx) => { await lockPeriod(ctx); },
  async version(ctx, id, { forUpdate }) {
    const sel = stockTx(ctx).select().from(openingBalances).where(eq(openingBalances.id, id));
    const [doc] = forUpdate ? await sel.for('update') : await sel;
    if (doc === undefined) return null;
    if (doc.kind === 'balances') {
      const lines = await balanceLines(ctx, id);
      return { kind: doc.kind, businessDate: doc.businessDate, lines: lines.length, digest: versionHash(lines) };
    }
    const lines = await stockTx(ctx).select({ lineNo: openingBalanceLines.lineNo, itemId: openingBalanceLines.itemId, locationId: openingBalanceLines.locationId,
      qty: openingBalanceLines.qty, value: openingBalanceLines.value, units: openingBalanceLines.units }).from(openingBalanceLines)
      .where(eq(openingBalanceLines.openingId, id)).orderBy(asc(openingBalanceLines.lineNo));
    return { kind: doc.kind, businessDate: doc.businessDate, lines: lines.length,
      digest: versionHash(lines.map((l) => ({ ...l, units: unitsOf.parse(l.units) }))) };
  },
  async approved(ctx, id) {
    const doc = await found(stockTx(ctx).select({ kind: openingBalances.kind, status: openingBalances.status, businessDate: openingBalances.businessDate })
      .from(openingBalances).where(eq(openingBalances.id, id)).for('update'), 'There are no such opening balances');
    if (doc.status !== 'draft') throw new AppError('wrong_status', `These opening balances are ${doc.status} already`);
    if (doc.kind === 'balances') await postBalances(ctx, id, doc.businessDate);
    else await postOpening(ctx, id, doc.businessDate);
  },
  async rejected(ctx, id, reason) {
    const tx = stockTx(ctx);
    const [doc] = await tx.update(openingBalances).set({ status: 'rejected', rejectReason: reason, decidedAt: new Date(), decidedBy: principalId(ctx.principal) })
      .where(and(eq(openingBalances.id, id), eq(openingBalances.status, 'draft'))).returning({ kind: openingBalances.kind });
    if (doc !== undefined) await uncommitImport(ctx, STEP[doc.kind === 'balances' ? 'balances' : 'stock'], `Its opening document was rejected: ${reason}`);
  },
};

type Doc = typeof openingBalances.$inferSelect;
async function headers(ctx: Ctx, docs: readonly Doc[]): Promise<Out<typeof getOpeningBalance>[]> {
  const totals = await totalsOf(ctx, docs.map((d) => d.id));
  const balances = await balanceTotals(ctx, docs.filter((d) => d.kind === 'balances').map((d) => d.id));
  const who = await principalsOf(ctx, docs.flatMap((d) => [d.createdBy, ...(d.decidedBy === null ? [] : [d.decidedBy])]));
  return docs.map((d) => ({ id: d.id, kind: z.enum(['stock', 'balances']).parse(d.kind), status: z.enum(['draft', 'posted', 'rejected']).parse(d.status),
    number: d.number, businessDate: d.businessDate,
    ...(d.kind === 'balances'
      ? { lines: balances.get(d.id)?.lines ?? 0, totals: { value: null, debit: balances.get(d.id)?.debit ?? roundMoney('0'),
        credit: balances.get(d.id)?.credit ?? roundMoney('0'), equity: balances.get(d.id)?.equity ?? roundMoney('0') } }
      : { lines: totals.get(d.id)?.lines ?? 0, totals: { value: totals.get(d.id)?.value ?? roundMoney('0'), debit: null, credit: null, equity: null } }),
    committedBy: who(d.createdBy), committedAt: isoMoment(d.createdAt), decidedBy: d.decidedBy === null ? null : who(d.decidedBy),
    decidedAt: d.decidedAt === null ? null : d.decidedAt.toISOString(), reason: d.rejectReason }));
}

/** GET /opening-balances: newest first, with the cut-over date. */
export async function openingBalancesPage(ctx: Ctx, input: In<typeof listOpeningBalances>): Promise<Out<typeof listOpeningBalances>> {
  const key = cursorOf(MOMENT_PAGE_KEY, input.after);
  const rows = await stockTx(ctx).select().from(openingBalances).where(and(
    input.filter.kind === undefined ? undefined : eq(openingBalances.kind, input.filter.kind),
    after([openingBalances.createdAt, openingBalances.id], key && [key.at, key.id], 'desc'),
  )).orderBy(desc(openingBalances.createdAt), desc(openingBalances.id)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ at: last.createdAt, id: last.id }));
  return { items: await headers(ctx, page), next,
    cutOverDate: ctx.settings.get(CUT_OVER_DATE), closedOn: ctx.settings.get(OPENING_CLOSED_ON) };
}

/** GET /opening-balances/:id. */
export async function openingBalanceById(ctx: Ctx, { id }: In<typeof getOpeningBalance>): Promise<Out<typeof getOpeningBalance>> {
  const doc = await found(stockTx(ctx).select().from(openingBalances).where(eq(openingBalances.id, id)).limit(1), 'There are no such opening balances');
  return found(headers(ctx, [doc]), 'There are no such opening balances');
}

/** GET /opening-balances/:id/lines: in file order. */
export async function openingBalanceLinesPage(ctx: Ctx, input: In<typeof listOpeningBalanceLines>): Promise<Out<typeof listOpeningBalanceLines>> {
  const key = cursorOf(LINE_KEY, input.after);
  const rows = await stockTx(ctx).select({ lineNo: openingBalanceLines.lineNo, itemId: items.id, sku: items.sku, itemName: items.name,
    locationId: locations.id, placeCode: locations.code, placeName: locations.name, qty: openingBalanceLines.qty, value: openingBalanceLines.value,
    units: openingBalanceLines.units }).from(openingBalanceLines).innerJoin(items, eq(items.id, openingBalanceLines.itemId))
    .innerJoin(locations, eq(locations.id, openingBalanceLines.locationId))
    .where(and(eq(openingBalanceLines.openingId, input.id), key === undefined ? undefined : gt(openingBalanceLines.lineNo, key.lineNo)))
    .orderBy(asc(openingBalanceLines.lineNo)).limit(input.limit + 1);
  const { page, next } = pageRows(rows, input.limit, (last) => ({ lineNo: last.lineNo }));
  return { items: page.map((r) => ({ ...r, qty: quantityString().parse(r.qty), value: roundMoney(r.value), units: unitsOf.parse(r.units) })),
    next };
}
