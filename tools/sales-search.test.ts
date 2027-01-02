// RAD-257 (ADR-001 §7a; the architect's rule) on a real PostgreSQL: deliveries, deliveries to invoice, delivery returns
// and credit notes are searched by number or party's name, and by date, over the whole list, within the reader's scope.
// A party's phone, email or GSTIN finds nothing. Bookings' search is in bookings.test.ts.
import { randomBytes, randomUUID } from 'node:crypto';
import { gstinCheckChar, moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addCreditNote, addDelivery, addDeliveryReturn, addInvoice, addOrder, confirmOrderNow, getDeliveryById, getInvoiceById, getOrderById, listCreditNotesPage,
  listDeliveriesPage, listDeliveryReturnsPage, listToInvoicePage, postInvoiceNow,
} from '@radcore/lib-sales';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postedDelivery } from './delivered-fixture.ts';
import { owners } from './owner-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'credit_notes:write', 'parties:write', 'parties:manage', 'items:write',
  'locations:write', 'cost:read', 'gst:write'];
const person = (ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: KEYS, ownScope });
const letters = (n: number) => [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
const digits = (n: number) => String(randomBytes(4).readUInt32BE() % 10 ** n).padStart(n, '0');

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the sales search tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('searching the sales lists', { timeout: 120_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  beforeAll(() => owners(su, staff));
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const staff = person();
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  /** A party with a phone, email and GSTIN, and its posted delivery. */
  const delivered = async () => {
    const made = await postedDelivery(run, su, DATE);
    const first14 = `27${letters(3)}P${letters(1)}${digits(4)}${letters(1)}1Z`;
    const private_ = { phone: `+919${digits(9)}`, email: `${letters(12).toLowerCase()}@example.test`, gstin: first14 + gstinCheckChar(first14) };
    const { rows } = await su.query<{ name: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.parties set phone = $2, email = $3, gstin = $4 from p where id = $1 returning name`, [made.partyId, private_.phone, private_.email, private_.gstin]);
    return { ...made, name: rows[0]?.name ?? '', private_ };
  };
  type Page = (ctx: Ctx, input: { filter: Record<string, unknown>; limit: number }) => Promise<{ items: { id: string }[] }>;
  const find = async (page: Page, filter: Record<string, unknown>, as: Principal = staff) =>
    (await run((ctx) => page(ctx, { filter, limit: 1 }), as)).items.map((r) => r.id);
  /** `target` is found by name, number and date past the first page, never by what's private, and only by those who may see it. */
  const searched = async (page: Page, target: { id: string; number?: string | undefined; name: string; private_: Record<string, string> }) => {
    expect(await find(page, { search: target.name.toLowerCase() })).toEqual([target.id]);
    // A draft has no number: its party's name stands in.
    expect(await find(page, { search: target.number ?? target.name })).toEqual([target.id]);
    expect(await find(page, { search: target.name, dates: { from: DATE, to: DATE } })).toEqual([target.id]);
    expect(await find(page, { search: target.name, dates: { to: '2026-11-01' } })).toEqual([]);
    for (const text of Object.values(target.private_)) expect(await find(page, { search: text })).toEqual([]);
    expect(await find(page, { search: target.name }, person(['sales:read']))).toEqual([]);
  };

  it('finds a delivery, and one waiting for its invoice, by number or party', async () => {
    const older = await delivered();
    const newer = await delivered();
    const numberOf = async (id: string) => (await run((ctx) => getDeliveryById(ctx, { id }))).number ?? '';
    // Newest first, so the older is past the first page; oldest first for the invoice queue, so the newer is.
    await searched(listDeliveriesPage, { ...older, id: older.deliveryId, number: await numberOf(older.deliveryId) });
    await searched(listToInvoicePage, { ...newer, id: newer.deliveryId, number: await numberOf(newer.deliveryId) });
  });

  it('pages through a party’s search, each of its deliveries of one date once', async () => {
    const at = await delivered();
    await delivered();
    const first = await run((ctx) => getDeliveryById(ctx, { id: at.deliveryId }));
    const one = quantityString().parse('1');
    const ids = await run(async (ctx) => {
      const { id: orderId } = await addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ itemId: at.itemId,
        qty: quantityString().parse('2'), rate: unitPriceString().parse('80000'), discountPercent: percentString({ max: '100' }).parse('0') }] });
      await confirmOrderNow(ctx, { id: orderId });
      const orderLineId = (await getOrderById(ctx, { id: orderId })).lines[0]?.id ?? '';
      const batches = first.lines[0]?.batches.map((b) => ({ batchId: b.batchId ?? '', qty: one })) ?? [];
      const draft = () => addDelivery(ctx, { orderId, locationId: first.locationId, businessDate: DATE, notes: null,
        lines: [{ orderLineId, qty: one, batches, serials: [] }] });
      return [at.deliveryId, (await draft()).id, (await draft()).id];
    });
    const seen: string[] = [];
    let after: string | undefined;
    do {
      const page = await run((ctx) => listDeliveriesPage(ctx, { filter: { search: at.name }, limit: 1, after }));
      seen.push(...page.items.map((d) => d.id));
      after = page.next ?? undefined;
    } while (after !== undefined);
    expect(seen.toSorted()).toEqual(ids.toSorted());
  });

  it('finds a delivery return and a credit note by their party', async () => {
    const [target, other] = [await delivered(), await delivered()];
    const returned = async (at: typeof target) => {
      const d = await run((ctx) => getDeliveryById(ctx, { id: at.deliveryId }));
      const batches = d.lines[0]?.batches.map((b) => ({ batchId: b.batchId, qty: quantityString().parse(b.qty) })) ?? [];
      return (await run((ctx) => addDeliveryReturn(ctx, { deliveryId: at.deliveryId, locationId: d.locationId, businessDate: DATE, reason: 'Came back', notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: quantityString().parse('1'), batches, serials: [] }] }))).id;
    };
    const first = await returned(target);
    await returned(other);
    await searched(listDeliveryReturnsPage, { ...target, id: first });

    const credited = async (at: typeof target) => run(async (ctx) => {
      const { id } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: quantityString().parse('1') }] });
      await postInvoiceNow(ctx, { id });
      const invoiceLineId = (await getInvoiceById(ctx, { id })).lines[0]?.id ?? '';
      return (await addCreditNote(ctx, { invoiceId: id, kind: 'value', businessDate: DATE, locationId: null, reason: 'Discount agreed', refund: null,
        lines: [{ invoiceLineId, taxable: moneyString().parse('100') }] })).id;
    });
    // Fresh deliveries: the ones above have gone back.
    const [buyer, next] = [await delivered(), await delivered()];
    const note = await credited(buyer);
    await credited(next);
    await searched(listCreditNotesPage, { ...buyer, id: note });
  });
});
