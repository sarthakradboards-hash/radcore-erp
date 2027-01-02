// RAD-113 (M3-09; ADR-007 §4, §7, §9; ADR-006 §6, F6, F7; RC-022, RC-113) on a real PostgreSQL, as the runtime login:
// invoices of posted deliveries. Each test's deliveries are committed; its invoices post inside one transaction that is
// rolled back, under the committed company profile (tools/test-database.ts) and never rewrites it. The
// database's own guards on a posted invoice (RA004) and its header-against-lines check at commit (RA006) are proved
// as the superuser at the end.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  addParty, allocatePayment, changeParty, journalEntryById, journalPage, openFinancialYear, paidOf, recordPayment, reverseAllocation, setCompanyProfile, setCreditTerms,
} from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, requestFor, unitPriceString } from '@radcore/lib-common';
import { gstr1Of, putGstRate } from '@radcore/lib-gst';
import { getDelivery, getOrder, listInvoices, recordEInvoice } from '@radcore/lib-sales/contract';
import { AppError, loadConfig, Settings, type Ctx, type Principal, today } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  acceptQuoteNow, addDelivery, addDeliveryReturn, addInvoice, addQuote, sendQuoteNow, changeInvoice, addOrder, confirmOrderNow, getDeliveryById, getInvoiceById, getOrderById, listToInvoicePage, listInvoicesPage,
  cancelInvoiceNow, changeOrder, invoicePrint, recordEInvoiceNow, salesDashboard, postDeliveryNow, postDeliveryReturnNow, postInvoiceNow, setPartyList,
} from '@radcore/lib-sales';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import salesRoutes from '../apps/api/src/routes/sales.ts';
import { takeBooksTurn } from './books-turn.ts';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';
import { sql } from 'drizzle-orm';
import { rawOf } from '../packages/db/src/tx.ts';
import { owners } from './owner-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156); the services bound dates by the real one.
const DEFAULT_DATE = '2026-11-15';
const DATE = DEFAULT_DATE;
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'invoices:cancel', 'parties:write', 'parties:manage', 'items:write',
  'locations:write', 'cost:read', 'gst:write', 'journal:read', 'company:write', 'payments:write', 'prices:approve'];
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const m = (s: string) => moneyString().parse(s);
// The company, in Maharashtra (27), as company.test.ts's second profile.
const COMPANY = { legalName: 'Radboards Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: 'Plot 4, Bhosari MIDC', addressLine2: null,
  city: 'Pune', pincode: '411019', reason: 'Invoicing in a test' };
class RolledBack extends Error {}

describe.skipIf(!url || !superUrl)('invoices', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  // The books' days are past ones, and only the built-in Owner back-dates an invoice (D-089): those who post here are Owners.
  beforeAll(async () => { await owners(su, staff); });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const failure = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  /** `fn` in one transaction with the company profile set, then rolled back: what it answers, or the code it threw. */
  async function inBooks<R>(fn: (ctx: Ctx) => Promise<R>, as: Principal = staff): Promise<R> {
    let out: R | undefined;
    await run(async (ctx) => {
      // One rolled-back books transaction at a time (RAD-76), under the committed company profile (tools/test-database.ts).
      await takeBooksTurn(ctx);
      out = await fn(ctx);
      throw new RolledBack();
    }, as).catch((e: unknown) => {
      if (!(e instanceof RolledBack)) throw e;
    });
    return out as R;
  }

  const shipFields = (state: string) => ({ shipAddressLine1: '7 Depot Road', shipCity: 'Nashik', shipPincode: '422001', shipStateCode: state });
  type Setup = { kind?: 'customer' | 'dealer' | 'franchisee'; state?: string; gstin?: string | null; address?: boolean; gst?: string; stock: string;
    stockRate: string; ordered: string;
    rate: string; delivered: string; maker?: Principal; on?: string; partyId?: string; ship?: string; list?: string };
  /** A customer with credit (in `state`, with or without a GSTIN and an address), an item rated `gst`%, a store holding
   * `stock` at `stockRate`, a confirmed order for `ordered` at `rate`, and a posted delivery of `delivered` of it. */
  async function setup(o: Setup) {
    const DATE = o.on ?? DEFAULT_DATE;
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const partyId = o.partyId ?? await (async () => {
        const { id } = await addParty(ctx, { name: `Party ${tag()}`, kinds: [o.kind ?? 'customer'], gstin: o.gstin ?? null, pan: null,
          composition: false,
          stateCode: o.state ?? '27', phone: null, email: null, addressLine1: o.address === false ? null : '12 MG Road', addressLine2: null,
          city: o.address === false ? null : 'Pune', pincode: o.address === false ? null : '411001', ...(o.ship === undefined ? {} : shipFields(o.ship)) });
        await setCreditTerms(ctx, { id, creditDays: 30, creditLimit: m('100000000'), reason: 'Test' });
        return id;
      })();
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      // An HSN of its own, rated from the test's day, so no other file's rate is the one in force for it (RC-115).
      // Eight digits under 78, which no other file uses: wide enough that two set-ups don't draw the same and share a rate.
      const hsn = `78${String(randomInt(1_000_000)).padStart(6, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse(o.gst ?? '5'), source: 'Notification 1/2017-CT(R)', note: null,
        reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `I-${tag()}`, name: 'Scooter', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false, purchasePrice: unitPriceString().parse('1') });
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Store ${tag()}`, kind: 'store' });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId, locationId: placeId,
        qty: q(o.stock), rate: unitPriceString().parse(o.stockRate), batches: [{ batchNo: 'B1', qty: q(o.stock) }] }] });
      return { partyId, itemId, placeId, hsn };
    }, o.maker);
    // The party's list prices the item at the order's rate: a priced line with no list rate needs approval (#256).
    // A party sold from a list is moved to a new one for this item (the earlier orders are already placed).
    if (o.partyId !== undefined) {
      const c = await su.connect();
      try {
        await c.query("begin; select set_config('app.principal', 'system:test', true)");
        await c.query('delete from radcore.party_price_lists where party_id = $1', [o.partyId]);
        await c.query('commit');
      } finally { c.release(); }
    }
    await priceListFrom(su, DATE, { [made.itemId]: o.list ?? o.rate }, { partyId: made.partyId });
    const at = await run(async (ctx) => {
      const { partyId, itemId, placeId, hsn } = made;
      const { id: orderId } = await addOrder(ctx, { partyId, businessDate: DATE, notes: null, lines: [{ itemId, qty: q(o.ordered),
        rate: unitPriceString().parse(o.rate), discountPercent: percentString({ max: '100' }).parse('0') }] });
      await confirmOrderNow(ctx, { id: orderId });
      return { partyId, itemId, placeId, hsn, orderId, orderLineId: (await getOrderById(ctx, { id: orderId })).lines[0]?.id ?? '' };
    }, o.maker);
    const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [at.itemId]);
    const delivery = await run(async (ctx) => {
      const { id } = await addDelivery(ctx, { orderId: at.orderId, locationId: at.placeId, businessDate: DATE, notes: null,
        lines: [{ orderLineId: at.orderLineId, qty: q(o.delivered), batches: [{ batchId: batch?.id ?? '', qty: q(o.delivered) }], serials: [] }] });
      await postDeliveryNow(ctx, { id });
      return getDeliveryById(ctx, { id });
    });
    return { ...at, batchId: batch?.id ?? '', deliveryId: delivery.id, deliveryLineId: delivery.lines[0]?.id ?? '', sentValue: delivery.lines[0]?.value };
  }
  type At = Awaited<ReturnType<typeof setup>>;
  /** Another order for the same party and item, made by `maker`, confirmed and delivered whole (`qty`): its delivery line. */
  const alsoFor = (at: At, qty: string, maker: Principal) => run(async (ctx) => {
    const { id: orderId } = await addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ itemId: at.itemId, qty: q(qty),
      rate: unitPriceString().parse('1000'), discountPercent: percentString({ max: '100' }).parse('0') }] });
    await confirmOrderNow(ctx, { id: orderId });
    const orderLineId = (await getOrderById(ctx, { id: orderId })).lines[0]?.id ?? '';
    const { id } = await addDelivery(ctx, { orderId, locationId: at.placeId, businessDate: DATE, notes: null,
      lines: [{ orderLineId, qty: q(qty), batches: [{ batchId: at.batchId, qty: q(qty) }], serials: [] }] });
    await postDeliveryNow(ctx, { id });
    return (await getDeliveryById(ctx, { id })).lines[0]?.id ?? '';
  }, maker);
  const bill = (ctx: Ctx, at: At, qty: string, more: { businessDate?: string; rate?: string } = {}) =>
    addInvoice(ctx, { partyId: at.partyId, businessDate: more.businessDate ?? DATE, notes: null,
      lines: [{ deliveryLineId: at.deliveryLineId, qty: q(qty), ...(more.rate === undefined ? {} : { rate: unitPriceString().parse(more.rate) }) }] });
  const post = async (ctx: Ctx, at: At, qty: string, more: Parameters<typeof bill>[3] = {}) => {
    const { id } = await bill(ctx, at, qty, more);
    return { id, ...(await postInvoiceNow(ctx, { id })) };
  };
  /** An invoice's entry as lines "account debit credit", in its order. */
  const entryOf = async (ctx: Ctx, invoiceId: string) => {
    const page = await journalPage(ctx, { limit: 100, filter: { from: DATE, to: DATE, kind: 'invoice' } });
    const id = page.items.find((e) => e.source.id === invoiceId)?.id ?? '';
    return (await journalEntryById(ctx, { id })).lines.map((l) => `${l.account.name} ${l.debit} ${l.credit}${l.partyId === null ? '' : ' party'}`);
  };

  // RAD-254: where the goods go is kept on the order, decides the place of supply, and the invoice takes it from there. The staff here can't
  // see addresses (no parties:contact), so this is also what they save.
  it.each([['27', '29', '0.00', '50.00', '0.00'], ['29', '27', '25.00', '0.00', '25.00']])('bills a party in %s shipped to %s from the order’s ship-to',
    async (billed, shipped, cgst, igst, sgst) => {
      const at = await setup({ state: billed, ship: shipped, stock: '1', stockRate: '600', ordered: '1', rate: '1000', delivered: '1' });
      const out = await inBooks(async (ctx) => {
        const { id } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }] });
        await postInvoiceNow(ctx, { id });
        return { order: await getOrderById(ctx, { id: at.orderId }), delivery: await getDeliveryById(ctx, { id: at.deliveryId }),
          invoice: await getInvoiceById(ctx, { id }) };
      });
      const to = { name: expect.stringMatching(/^Party /), address: '7 Depot Road, Nashik 422001', stateCode: shipped };
      expect([out.order.shipTo, out.delivery.shipTo, out.invoice.shipTo]).toEqual([to, to, to]);
      expect([out.order.amounts.igst, out.order.amounts.placeOfSupply]).toEqual([igst, shipped]);
      expect([out.invoice.placeOfSupply, out.invoice.cgst, out.invoice.sgst, out.invoice.igst]).toEqual([shipped, cgst, sgst, igst]);
    });

  it('keeps an order’s ship-to when the party changes, keeps or clears it on a change, and refuses to mix two on one invoice', async () => {
    const at = await setup({ ship: '29', stock: '3', stockRate: '600', ordered: '1', rate: '1000', delivered: '1' });
    await run((ctx) => changeParty(ctx, { id: at.partyId, ...shipFields('24') }));
    const other = await alsoFor(at, '1', staff);
    const line = { itemId: at.itemId, qty: q('1'), rate: unitPriceString().parse('1000'), discountPercent: percentString({ max: '100' }).parse('0') };
    const out = await inBooks(async (ctx) => {
      const kept = (await getOrderById(ctx, { id: at.orderId })).shipTo?.stateCode;
      const mixed = await failure(addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }, { deliveryLineId: other, qty: q('1') }] }));
      const { id } = await addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line] });
      const shipOf = async () => (await getOrderById(ctx, { id })).shipTo?.stateCode ?? null;
      await changeParty(ctx, { id: at.partyId, ...shipFields('07') });
      await changeOrder(ctx, { id, partyId: at.partyId, businessDate: DATE, notes: 'Again', lines: [line] });
      const same = await shipOf();
      await changeOrder(ctx, { id, partyId: at.partyId, businessDate: DATE, notes: null, lines: [line], shipTo: null });
      return { kept, mixed, same, cleared: await shipOf() };
    });
    expect(out).toEqual({ kept: '29', mixed: 'ship_to_differs', same: '24', cleared: null });
  });

  it('keeps an address typed on a new order, copies the party’s on an accepted quote, and takes the new party’s when the party changes', async () => {
    const at = await setup({ ship: '29', stock: '1', stockRate: '600', ordered: '1', rate: '1000', delivered: '1' });
    const out = await inBooks(async (ctx) => {
      const head = { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ itemId: at.itemId, qty: q('1'), rate: unitPriceString().parse('1000'), discountPercent: percentString({ max: '100' }).parse('0') }] };
      const to = { name: 'Site office', address: '3 Ring Road, Delhi 110001', stateCode: '07' };
      const { id } = await addOrder(ctx, { ...head, shipTo: to });
      const typed = await getOrderById(ctx, { id });
      const { id: quoteId } = await addQuote(ctx, { ...head, validUntil: null });
      await sendQuoteNow(ctx, { id: quoteId });
      const { orderId } = await acceptQuoteNow(ctx, { id: quoteId, businessDate: DATE });
      const { id: partyId } = await addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null, ...shipFields('24') });
      await changeOrder(ctx, { ...head, id, partyId });
      return { typed: [typed.shipTo, typed.amounts.placeOfSupply], to, quoted: (await getOrderById(ctx, { id: orderId })).shipTo?.stateCode,
        moved: (await getOrderById(ctx, { id })).shipTo?.stateCode };
    });
    expect([out.typed, out.quoted, out.moved]).toEqual([[out.to, '07'], '29', '24']);
  });

  it('bills two orders to one address together after the party was renamed between them', async () => {
    const at = await setup({ ship: '29', stock: '2', stockRate: '600', ordered: '1', rate: '1000', delivered: '1' });
    await run((ctx) => changeParty(ctx, { id: at.partyId, name: `Renamed ${tag()}` }));
    const other = await alsoFor(at, '1', staff);
    expect(await inBooks((ctx) => failure(addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
      lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }, { deliveryLineId: other, qty: q('1') }] })))).toBe('ok');
  });

  it('masks the ship-to address of an order and a delivery without parties:contact, over the real routes', async () => {
    const at = await setup({ ship: '29', stock: '1', stockRate: '600', ordered: '1', rate: '1000', delivered: '1' });
    const cfg = loadConfig(testSettings(), 'api');
    const fetchAs = async (permissions: string[]) => {
      const p: Principal = { kind: 'user', userId: randomUUID(), permissions: ['sales:read', ...permissions] };
      const server = await listen(createApp(cfg, { info: () => {}, error: () => {} }, { db, authenticate: async () => p, routes: salesRoutes }), 0, '127.0.0.1');
      try {
        const get = async (path: string) => ((await (await fetch(`http://127.0.0.1:${server.port}${path}`,
          { headers: { origin: cfg.publicOrigin, 'sec-fetch-site': 'same-origin' } })).json()) as { shipTo: { address: unknown; stateCode: string } }).shipTo;
        return [await get(requestFor(getOrder, { id: at.orderId }).path), await get(requestFor(getDelivery, { id: at.deliveryId }).path)];
      } finally {
        await server.stop();
      }
    };
    const masked = expect.objectContaining({ address: { masked: '••••••' }, stateCode: '29' });
    const shown = expect.objectContaining({ address: '7 Depot Road, Nashik 422001', stateCode: '29' });
    expect([await fetchAs([]), await fetchAs(['parties:contact'])]).toEqual([[masked, masked], [shown, shown]]);
  });

  // Migration 0197: a draft from before 0194 holds no ship-to. Run again here over such drafts, its triggers on, and rolled back.
  it('fills an old draft’s ship-to from its orders, and leaves one whose orders differ, which posting refuses', async () => {
    const at = await setup({ ship: '29', stock: '4', stockRate: '600', ordered: '1', rate: '1000', delivered: '1' });
    const [second, third, fourth] = [await alsoFor(at, '1', staff), await alsoFor(at, '1', staff), await alsoFor(at, '1', staff)];
    const draft = async (...ids: string[]) => (await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
      lines: ids.map((deliveryLineId) => ({ deliveryLineId, qty: q('1') })) }))).id;
    const [one, two, posted] = [await draft(at.deliveryLineId), await draft(second, third), await draft(fourth)];
    const c = await su.connect();
    try {
      // As they were before 0194: no ship-to on the drafts, and one order that goes elsewhere.
      await c.query("begin; select set_config('app.principal', 'system:test', true); set local session_replication_role = replica");
      await c.query('update radcore.invoices set ship_to_name = null, ship_to_address = null, ship_to_state_code = null where id = any($1)', [[one, two, posted]]);
      await c.query(`update radcore.sales_orders set ship_to_state_code = '24' where id = (select d.order_id from radcore.deliveries d
        join radcore.delivery_lines l on l.delivery_id = d.id where l.id = $1)`, [third]);
      await c.query('commit');
    } finally {
      c.release();
    }
    const migration = await readFile(new URL('../packages/db/migrations/0197_draft_invoice_ship_to.sql', import.meta.url), 'utf8');
    const out = await inBooks(async (ctx) => {
      await postInvoiceNow(ctx, { id: posted });
      await rawOf(ctx.tx).execute(sql.raw(migration));
      const states = [];
      for (const id of [one, two, posted]) states.push((await getInvoiceById(ctx, { id })).shipTo?.stateCode ?? null);
      return { states, refused: await failure(postInvoiceNow(ctx, { id: two })) };
    });
    expect(out).toEqual({ states: ['29', null, null], refused: 'ship_to_differs' });
  });

  it('refuses half a shipping address, and one too long for an order', async () => {
    const party = { name: `Party ${tag()}`, kinds: ['customer' as const], gstin: null, pan: null, composition: false, stateCode: '27', phone: null,
      email: null, addressLine1: null, addressLine2: null, city: null, pincode: null };
    const add = (more: object) => failure(run((ctx) => addParty(ctx, { ...party, ...more })));
    expect(await add({ shipAddressLine1: '7 Depot Road' })).toBe('invalid_input');
    expect(await add({ ...shipFields('29'), shipAddressLine1: 'a'.repeat(200), shipAddressLine2: 'b'.repeat(200) })).toBe('invalid_input');
  });

  // F6 (RC-022): the delivery's cost moves from GDNI to COGS; the issuer is frozen, so a later profile change doesn't
  // reach it; each line keeps the rate in force when it posted and its source; its total is its Debtors line.
  it('posts F6: Debtors 84,000.00 against Sales and CGST and SGST, and the cost from GDNI to COGS, frozen once posted', async () => {
    const at = await setup({ stock: '4', stockRate: '61250', ordered: '1', rate: '80000', delivered: '1' });
    const out = await inBooks(async (ctx) => {
      // The company row first, as it will be rewritten below: ADR-006 §1's order, company before the counters posting
      // draws. Taken after them, it waited on any other test holding it FOR SHARE while that test waited on these
      // counters (RAD-76, auditor-2 on #335).
      await rawOf(ctx.tx).execute(sql`select id from radcore.company for update`);
      const posted = await post(ctx, at, '1');
      const entry = await entryOf(ctx, posted.id);
      await setCompanyProfile(ctx, { ...COMPANY, legalName: 'Radboards Mobility Pvt Ltd', city: 'Mumbai', pincode: '400001' });
      await putGstRate(ctx, { hsn: at.hsn, effectiveFrom: DATE, rate: percentString().parse('12'), source: 'A later notification', note: null, reason: 'Test' });
      const invoice = await getInvoiceById(ctx, { id: posted.id });
      const waiting = await listToInvoicePage(ctx, { limit: 50, filter: { partyId: at.partyId } });
      return { posted, entry, invoice, waiting: waiting.items.length };
    });
    expect([out.posted.number, out.posted.total]).toEqual([expect.stringMatching(/^INV\/\d{2}-\d{2}\/\d{5}$/), '84000.00']);
    expect(out.entry).toEqual(['Debtors 84000.00 0.00 party', 'Sales 0.00 80000.00', 'Output CGST 0.00 2000.00', 'Output SGST 0.00 2000.00',
      'Cost of Goods Sold 61250.00 0.00', 'Goods Delivered Not Invoiced 0.00 61250.00']);
    const i = out.invoice;
    expect([i.status, i.total, i.taxable, i.cgst, i.sgst, i.igst, i.roundOff, i.placeOfSupply]).toEqual(['posted', '84000.00', '80000.00',
      '2000.00', '2000.00', '0.00', '0.00', '27']);
    expect([i.issuer?.legalName, i.issuer?.gstin, i.issuer?.city, i.buyer?.stateCode, i.buyer?.gstin]).toEqual(['Radboards Pvt Ltd',
      '27AAPFU0939F1ZV', 'Pune', '27', null]);
    expect(i.lines.map((l) => [l.hsn, l.gstRate, l.gstRateSource, l.taxable, l.cgst, l.lineTotal, l.cost])).toEqual([[at.hsn, '5.000000',
      'Notification 1/2017-CT(R)', '80000.00', '2000.00', '84000.00', '61250.00']]);
    expect(out.waiting).toBe(0);
  });

  it('keeps an invoice’s sections and notes, and changes no amount, entry or GSTR-1 line (RAD-228)', async () => {
    // Two invoices of two lines each, one at 5% and one at 12%; the first has texts.
    const one = (gst: string, partyId?: string) => setup({ gst, stock: '4', stockRate: '61250', ordered: '1', rate: '80000', delivered: '1', ...(partyId === undefined ? {} : { partyId }) });
    const a1 = await one('5');
    const b1 = await one('5');
    const [a2, b2] = [await one('12', a1.partyId), await one('12', b1.partyId)];
    const [a, b] = [a1, b1];
    const texts = [{ afterLine: 0, kind: 'section' as const, text: 'Order <b>1</b> & more' }, { afterLine: 1, kind: 'note' as const, text: 'Thank you' }];
    const out = await inBooks(async (ctx) => {
      await rawOf(ctx.tx).execute(sql`select id from radcore.company for update`);
      const twoLines = (x: At, y: At) => [{ deliveryLineId: x.deliveryLineId, qty: q('1') }, { deliveryLineId: y.deliveryLineId, qty: q('1') }];
      const withTexts = await addInvoice(ctx, { partyId: a.partyId, businessDate: DATE, notes: null, texts, lines: twoLines(a1, a2) });
      const plainDraft = await addInvoice(ctx, { partyId: b.partyId, businessDate: DATE, notes: null, lines: twoLines(b1, b2) });
      const plain = { id: plainDraft.id, ...(await postInvoiceNow(ctx, { id: plainDraft.id })) };
      const draft = (await getInvoiceById(ctx, { id: withTexts.id })).texts;
      // A save that sends no texts leaves them as they were (RAD-228).
      await changeInvoice(ctx, { id: withTexts.id, partyId: a.partyId, businessDate: DATE, notes: null, lines: twoLines(a1, a2) });
      expect((await getInvoiceById(ctx, { id: withTexts.id })).texts).toEqual(draft);
      const posted = { id: withTexts.id, ...(await postInvoiceNow(ctx, { id: withTexts.id })) };
      const same = async (id: string) => {
        const i = await getInvoiceById(ctx, { id });
        const { rows } = await rawOf(ctx.tx).execute(sql`select qty, gst_rate, supply_kind, taxable, cgst, sgst, igst, cess, invoice_value
          from radcore.gst_outward_lines where invoice_id = ${id} order by gst_rate, supply_kind, taxable`) as unknown as { rows: unknown[] };
        // GSTR-1's Table 12 for this invoice's own HSN, through the return itself.
        const g = await gstr1Of({ ...ctx, settings: new Settings([{ key: 'gst.hsn_digits', value: '8' }]) }, { month: DATE.slice(0, 7) });
        const hsn = g.table12.filter((r) => i.lines.some((l) => l.hsn === r.hsn)).toSorted((x, y) => x.rate.localeCompare(y.rate)).map((r) => [r.part, r.rate, r.qty, r.taxable, r.cgst, r.sgst, r.igst]);
        return { amounts: [i.total, i.taxable, i.cgst, i.sgst, i.igst, i.roundOff, i.lines.length], entry: await entryOf(ctx, id), gstr1: rows, hsn };
      };
      // What we record for the e-invoice (the IRN apart, which is unique) reads back the same, and prints the same.
      const einv = (n: string) => recordEInvoice.input.parse({ id: n, irn: (n.replace(/-/g, '') + 'a'.repeat(64)).slice(0, 64), ackNumber: '112410012345678', ackDate: DATE, qr: 'eyJhbGciOiJSUzI1NiJ9.signed.qr' });
      for (const id of [posted.id, plain.id]) await recordEInvoiceNow(ctx, einv(id));
      const recorded = async (id: string) => ({ ...(await getInvoiceById(ctx, { id })).eInvoice, irn: '' });
      const read = await invoicePrint.read(ctx, posted.id);
      const model = invoicePrint.layout(read, 'a4').find((x) => x.kind === 'table');
      // The tax invoice shows everything Rule 46 asks, texts or not: its blocks differ from the same invoice's without texts only by the text rows.
      const without = invoicePrint.layout({ ...read, texts: [] }, 'a4');
      const bare = (bs: typeof without) => bs.map((x) => (x.kind === 'table' ? { ...x, rows: x.rows.filter((r) => !('span' in r)) } : x));
      const kept = (await getInvoiceById(ctx, { id: posted.id })).texts;
      const [sameA, sameB] = [await same(posted.id), await same(plain.id)];
      const einvoice = [await recorded(posted.id), await recorded(plain.id)];
      // Posted, its texts are as fixed as its lines: the database refuses a write (last, as it ends the transaction).
      const refused = await rawOf(ctx.tx).execute(sql`update radcore.invoice_texts set text = 'x' where invoice_id = ${posted.id}`)
        .then(() => 'written', (e: unknown) => String((e as { cause?: { message?: string } }).cause?.message ?? e));
      return { draft, kept, einvoice, a: sameA, b: sameB, model, refused, printed: bare(invoicePrint.layout(read, 'a4')), plain: bare(without) };
    });
    expect(out.draft).toEqual(texts);
    expect(out.kept).toEqual(texts);
    expect(out.a).toEqual(out.b);
    expect(out.einvoice[0]).toEqual(out.einvoice[1]);
    expect(out.einvoice[0]?.ackNumber).toBe('112410012345678');
    expect(out.printed).toEqual(out.plain);
    expect(out.a.hsn).toEqual([['b2c', '12.000000', '1', '80000.00', '4800.00', '4800.00', '0.00'], ['b2c', '5.000000', '1', '80000.00', '2000.00', '2000.00', '0.00']]);
    expect(out.a.amounts).toEqual(['173600.00', '160000.00', '6800.00', '6800.00', '0.00', '0.00', 2]);
    expect(out.model?.kind === 'table' ? out.model.rows.map((r) => ('span' in r ? r.span : r[0])) : []).toEqual(['Order <b>1</b> & more', '1', 'Thank you', '2']);
    expect(out.refused).not.toBe('written');
  });

  it('lists the invoices that bill an order’s deliveries, and no other order’s', async () => {
    const at = await setup({ stock: '3', stockRate: '100', ordered: '2', rate: '1000', delivered: '2' });
    const other = await alsoFor(at, '1', staff);
    const out = await inBooks(async (ctx) => {
      const first = await post(ctx, at, '1');
      const second = await bill(ctx, at, '1');
      await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ deliveryLineId: other, qty: q('1') }] });
      const listed = await listInvoicesPage(ctx, { filter: { orderId: at.orderId }, limit: 10 });
      return { expected: [first.id, second.id], listed: listed.items.map((i) => i.id) };
    });
    expect(out.listed.sort()).toEqual(out.expected.sort());
  });

  it('names every delivery and order an invoice bills, and filters by delivery (RAD-246)', async () => {
    const at = await setup({ stock: '3', stockRate: '100', ordered: '1', rate: '1000', delivered: '1' });
    const other = await alsoFor(at, '1', staff);
    const out = await inBooks(async (ctx) => {
      const { id } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }, { deliveryLineId: other, qty: q('1') }] });
      // One that doesn't bill the second delivery, which the filter must leave out.
      await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }] });
      const billed = (await getInvoiceById(ctx, { id })).deliveries;
      const second = billed.find((d) => d.orderId !== at.orderId);
      const listed = await listInvoicesPage(ctx, { filter: { deliveryId: second!.id }, limit: 10 });
      const orders: (string | null)[] = [];
      const numbers: (string | null)[] = [];
      for (const d of billed) {
        orders.push((await getOrderById(ctx, { id: d.orderId })).number);
        numbers.push((await getDeliveryById(ctx, { id: d.id })).number);
      }
      return { id, billed, orders, numbers, listed: listed.items.map((i) => i.id) };
    });
    expect(out.billed).toHaveLength(2);
    expect(out.billed.map((d) => d.orderNumber)).toEqual(out.orders);
    expect(out.billed.map((d) => d.number)).toEqual(out.numbers);
    expect(out.numbers).toEqual([...out.numbers].sort());
    expect(out.listed).toEqual([out.id]);
  });

  it('lets only the Owner post an invoice dated before today (D-089)', async () => {
    const at = await setup({ stock: '1', stockRate: '600', ordered: '1', rate: '1000', delivered: '1' });
    const clerk: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
    expect(await inBooks((ctx) => failure(post(ctx, at, '1')), clerk)).toBe('backdate_owner_only');
    expect((await inBooks((ctx) => post(ctx, at, '1'))).number).toMatch(/^INV/);
  });

  it('keeps staff’s draft for yesterday’s delivery, which the Owner dates back and posts (D-089)', async () => {
    const at = await setup({ stock: '1', stockRate: '600', ordered: '1', rate: '1000', delivered: '1' });
    const clerk: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
    const draft = { partyId: at.partyId, notes: null, lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }] };
    const { id } = await run((ctx) => addInvoice(ctx, { ...draft, businessDate: today() }), clerk);
    expect(await inBooks((ctx) => failure(postInvoiceNow(ctx, { id })), clerk)).toBe('invoice_too_late');
    expect((await inBooks(async (ctx) => {
      await changeInvoice(ctx, { id, ...draft, businessDate: DATE });
      return postInvoiceNow(ctx, { id });
    })).number).toMatch(/^INV/);
  });

  // F7 (ADR-005 §2, RAD-96): a total rounded to the rupee, with its round-off under 1 posted to Round Off.
  it('rounds F7’s 1,221.30 to 1,221.00, posting the 0.30 to Round Off', async () => {
    const at = await setup({ gst: '18', stock: '10', stockRate: '200', ordered: '3', rate: '345', delivered: '3' });
    const out = await inBooks(async (ctx) => {
      const posted = await post(ctx, at, '3');
      return { posted, entry: await entryOf(ctx, posted.id), invoice: await getInvoiceById(ctx, { id: posted.id }) };
    });
    expect([out.invoice.taxable, out.invoice.cgst, out.invoice.sgst, out.invoice.roundOff, out.invoice.total])
      .toEqual(['1035.00', '93.15', '93.15', '-0.30', '1221.00']);
    expect(out.entry).toEqual(['Debtors 1221.00 0.00 party', 'Sales 0.00 1035.00', 'Output CGST 0.00 93.15', 'Output SGST 0.00 93.15',
      'Round Off 0.30 0.00', 'Cost of Goods Sold 600.00 0.00', 'Goods Delivered Not Invoiced 0.00 600.00']);
  });

  it('records as it posts that the buyer is a franchise, and keeps that when the party changes (D-054)', async () => {
    const at = await setup({ kind: 'franchisee', stock: '1', stockRate: '200', ordered: '1', rate: '345', delivered: '1' });
    const out = await inBooks(async (ctx) => {
      const { id } = await post(ctx, at, '1');
      await rawOf(ctx.tx).execute(sql`update radcore.parties set franchisee = false, dealer = true where id = ${at.partyId}`);
      return (await rawOf(ctx.tx).execute(sql`select to_franchise from radcore.invoices where id = ${id}`) as { rows: unknown[] }).rows;
    });
    expect(out).toEqual([{ to_franchise: true }]);
  });

  // CA-08: the place of supply is the buyer's state, or the ship-to state: IGST between states, CGST and SGST within.
  it('charges IGST to a buyer in another state, and CGST and SGST when the goods go to one in ours', async () => {
    const buyer = { state: '29', gstin: '29AAACR5055K1Z3', stock: '1', stockRate: '100', ordered: '1', rate: '1000', delivered: '1' };
    const at = await setup(buyer);
    // A second buyer, with a GSTIN of its own: one party holds each.
    const near = await setup({ ...buyer, gstin: '29AAACN4321K1ZG', ship: '27' });
    const out = await inBooks(async (ctx) => {
      const away = await post(ctx, at, '1');
      const here = await post(ctx, near, '1');
      return [await getInvoiceById(ctx, { id: away.id }), await getInvoiceById(ctx, { id: here.id })];
    });
    expect(out.map((i) => [i.placeOfSupply, i.cgst, i.sgst, i.igst, i.buyer?.gstin])).toEqual([['29', '0.00', '0.00', '50.00', '29AAACR5055K1Z3'],
      ['27', '25.00', '25.00', '0.00', '29AAACN4321K1ZG']]);
  });

  // RAD-277: what a draft shows is what posting it stores, to the paisa: a discounted odd-paise line, an exempt one and
  // a charge of its own, within the state and across it, each drawn from its own delivery.
  it.each([['27', null], ['29', '29AAACD7777K1Z5']])('shows a draft’s amounts as posting stores them, for a buyer in %s', async (state, gstin) => {
    const first = await setup({ state, gstin, gst: '18', stock: '10', stockRate: '200', ordered: '3', rate: '345.55', delivered: '3' });
    const more = { partyId: first.partyId, stock: '1', stockRate: '10', ordered: '1', delivered: '1' };
    const exempt = await setup({ ...more, gst: '0', rate: '99.99' });
    // The party's list is the last one set up: listed under its rate, this line's own discount needs no one's approval.
    const charge = await setup({ ...more, gst: '5', rate: '150.45', list: '100' });
    const out = await inBooks(async (ctx) => {
      const { id } = await addInvoice(ctx, { partyId: first.partyId, businessDate: DATE, notes: null,
        lines: [first, exempt, charge].map((x, i) => ({ deliveryLineId: x.deliveryLineId, qty: q(i === 0 ? '3' : '1'),
          ...(i === 2 ? { discountPercent: percentString({ max: '100' }).parse('2.5') } : {}) })) });
      const draft = await getInvoiceById(ctx, { id });
      await postInvoiceNow(ctx, { id });
      return [draft, await getInvoiceById(ctx, { id })];
    });
    const figures = (i: (typeof out)[number]) => ({ placeOfSupply: i.placeOfSupply, taxable: i.taxable, cgst: i.cgst, sgst: i.sgst,
      igst: i.igst, cess: i.cess, roundOff: i.roundOff, total: i.total,
      lines: i.lines.map((l) => [l.hsn, l.gstRate, l.gstRateSource, l.taxable, l.cgst, l.sgst, l.igst, l.lineTotal]) });
    expect(out[0]?.note).toBeNull();
    expect(out[0]?.total).not.toBe('0.00');
    expect(figures(out[0]!)).toEqual(figures(out[1]!));
  });

  it('says why a draft’s tax can’t be worked out on its date', async () => {
    const at = await setup({ stock: '1', stockRate: '10', ordered: '1', rate: '100', delivered: '1' });
    const hsn = `9999${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
    const { id } = await run((ctx) => bill(ctx, at, '1'));
    await su.query("with p as (select set_config('app.principal', 'system:test', true)) update radcore.items set hsn = $2 from p where id = $1", [at.itemId, hsn]);
    const draft = await run((ctx) => getInvoiceById(ctx, { id }));
    expect(draft.note).toContain(`No GST rate covers HSN ${hsn}`);
    expect(draft.taxable).toBe('100.00');
  });

  // ADR-006 §4: an invoice and a return share a delivery line; each takes round(V × q / Q, 2), the last clearing it.
  it('shares a delivery line with a return, the last of them clearing its cost exactly, and bills no more than is out', async () => {
    const at = await setup({ stock: '3', stockRate: '33.333334', ordered: '3', rate: '50', delivered: '3' });
    const out = await inBooks(async (ctx) => {
      const first = await post(ctx, at, '1');
      const { id } = await addDeliveryReturn(ctx, { deliveryId: at.deliveryId, locationId: at.placeId, businessDate: DATE, reason: 'Came back', notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1'), batches: [{ batchId: at.batchId, qty: q('1') }], serials: [] }] });
      await postDeliveryReturnNow(ctx, { id });
      const over = await failure(bill(ctx, at, '2'));
      const last = await post(ctx, at, '1');
      const lines = [(await getInvoiceById(ctx, { id: first.id })).lines[0]?.cost, (await getInvoiceById(ctx, { id: last.id })).lines[0]?.cost];
      return { over, lines };
    });
    expect(at.sentValue).toBe('100.00');
    expect(out).toEqual({ over: 'over_quantity', lines: ['33.33', '33.34'] });
  });

  // ADR-007 §4 (CA-09): not before a delivery it bills, nor after its earliest by more than the lag (0 by default).
  it('dates an invoice on its delivery’s day, not before nor after', async () => {
    const at = await setup({ stock: '1', stockRate: '100', ordered: '1', rate: '1000', delivered: '1' });
    const out = await inBooks(async (ctx) => [await failure(post(ctx, at, '1', { businessDate: '2026-11-14' })),
      await failure(post(ctx, at, '1', { businessDate: '2026-11-16' }))]);
    expect(out).toEqual(['date_before_source', 'invoice_too_late']);
  });

  // RC-113 (Rule 46, CA-43): a buyer is B2B by the GSTIN on the invoice, never by the party's type. A dealer without a
  // GSTIN is unregistered, named with an address once the invoice reaches 50,000; a customer with a GSTIN needs none.
  it('needs an unregistered buyer’s address at 50,000, whatever its type, and a registered one’s never', async () => {
    const dealer = await setup({ kind: 'dealer', address: false, stock: '1', stockRate: '100', ordered: '1', rate: '50000', delivered: '1' });
    const small = await setup({ kind: 'dealer', address: false, stock: '1', stockRate: '100', ordered: '1', rate: '47000', delivered: '1' });
    const registered = await setup({ gstin: '27AAACR5055K1Z7', address: false, stock: '1', stockRate: '100', ordered: '1', rate: '50000',
      delivered: '1' });
    const out = await inBooks(async (ctx) => [await failure(post(ctx, dealer, '1')), await failure(post(ctx, small, '1')),
      await failure(post(ctx, registered, '1'))]);
    expect(out).toEqual(['buyer_details_required', 'ok', 'ok']);
  });

  // ADR-007 §9 (the architect on RAD-113): credit is checked again at the invoice, and price only on a line not at its
  // order's price, below cost and its discount measured from the party's list on the invoice's date, never from the
  // rate typed: a 10% cut is over the maker's limit (the default, at most 2%). A line at its order's price isn't checked.
  it('checks a repriced line against cost and the party’s list, and leaves one at its order’s price alone', async () => {
    // One left at the store, so its average (100.00) is the cost the changed lines are checked against.
    const at = await setup({ stock: '4', stockRate: '100', ordered: '3', rate: '1000', delivered: '3' });
    // Another list for the party, set through the service, as prices:approve would (the architect on RAD-113).
    const list = await priceListFrom(su, DATE, { [at.itemId]: '1000' });
    await run((ctx) => setPartyList(ctx, { partyId: at.partyId, priceListId: list, reason: 'The dealer list' }));
    const out = await inBooks(async (ctx) => {
      const issues = (rate: string) => post(ctx, at, '1', { rate }).then(() => 'ok', (e: unknown) => (e as AppError).issues.map((i) => i.code).join());
      return [await issues('50'), await issues('900'), await failure(post(ctx, at, '1'))];
    });
    expect(out).toEqual(['below_cost,over_discount', 'over_discount', 'ok']);
  });

  // RAD-116: a posted invoice is a receivable charge, its total what receipts are allocated against.
  it('takes a receipt’s allocation against its total', async () => {
    const at = await setup({ stock: '1', stockRate: '100', ordered: '1', rate: '1000', delivered: '1' });
    const out = await inBooks(async (ctx) => {
      const invoice = await post(ctx, at, '1');
      const bank = (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
      const receipt = await recordPayment(ctx, { kind: 'receipt', partyId: at.partyId, businessDate: DATE, amount: m('500'), accountId: bank });
      await allocatePayment(ctx, { id: receipt.id, businessDate: DATE, lines: [{ documentTable: 'invoices', documentId: invoice.id, amount: m('500') }] });
      // RAD-277: the invoice names its receipt, to who may read payments.
      const named = (await getInvoiceById(ctx, { id: invoice.id })).receipts.map((r) => r.id === receipt.id);
      const blind = { ...ctx, can: (p: string, record?: Parameters<typeof ctx.can>[1]) => p !== 'payments:read' && ctx.can(p, record) };
      const unseen = (await getInvoiceById(blind, { id: invoice.id })).receipts;
      return [invoice.total, (await paidOf(ctx, 'invoices', [invoice.id])).get(invoice.id)?.paid, named, unseen];
    }, { ...staff, permissions: [...KEYS, 'payments:read'] });
    expect(out).toEqual(['1050.00', '500.00', [true], []]);
  });

  // RAD-223: the row's payment status and the filter are one definition; a page of one walks the filtered list.
  it('says how each invoice is paid, over several receipts and a reversed one, and filters by it', async () => {
    const at = await setup({ stock: '4', stockRate: '100', ordered: '4', rate: '1000', delivered: '4' });
    const out = await inBooks(async (ctx) => {
      const [inParts, unpaid, undone] = [await post(ctx, at, '1'), await post(ctx, at, '1'), await post(ctx, at, '1')];
      const draft = await bill(ctx, at, '1');
      const bank = (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
      const pay = async (documentId: string, amount: string) => {
        const receipt = await recordPayment(ctx, { kind: 'receipt', partyId: at.partyId, businessDate: DATE, amount: m(amount), accountId: bank });
        await allocatePayment(ctx, { id: receipt.id, businessDate: DATE, lines: [{ documentTable: 'invoices', documentId, amount: m(amount) }] });
        return receipt.id;
      };
      const names = new Map([[inParts.id, 'inParts'], [unpaid.id, 'unpaid'], [undone.id, 'undone'], [draft.id, 'draft']]);
      const list = async (paymentStatus?: 'not_paid' | 'partially_paid' | 'paid' | 'reversed') => {
        const seen: [string, string | null][] = [];
        let next: string | undefined;
        do {
          const page = listInvoices.output.parse(await listInvoicesPage(ctx, { limit: 1, filter: { partyId: at.partyId,
            ...(paymentStatus === undefined ? {} : { paymentStatus }) }, ...(next === undefined ? {} : { after: next }) }));
          seen.push(...page.items.map((i): [string, string | null] => [names.get(i.id) ?? '', i.paymentStatus]));
          next = page.next ?? undefined;
        } while (next !== undefined);
        return seen.toSorted();
      };
      await pay(inParts.id, '500');
      const receiptId = await pay(undone.id, '1050');
      const before = await list();
      const { rows: [applied] } = (await rawOf(ctx.tx).execute(sql`select id from radcore.payment_allocations where payment_id = ${receiptId}`)) as unknown as { rows: { id: string }[] };
      await reverseAllocation(ctx, { id: applied?.id ?? '', businessDate: DATE, reason: 'Applied in error' });
      await pay(inParts.id, '550');
      return { before, all: await list(), notPaid: await list('not_paid'), partly: await list('partially_paid'), paid: await list('paid') };
    });
    expect(out).toEqual({
      before: [['draft', null], ['inParts', 'partially_paid'], ['undone', 'paid'], ['unpaid', 'not_paid']],
      all: [['draft', null], ['inParts', 'paid'], ['undone', 'not_paid'], ['unpaid', 'not_paid']],
      notPaid: [['undone', 'not_paid'], ['unpaid', 'not_paid']], partly: [], paid: [['inParts', 'paid']] });
  });

  // RAD-211: the dashboard's sums are the invoice list's posted rows, for the same viewer and dates: a month's last and first
  // days, a cancelled invoice out, a partly paid one split by status, and an own-scope viewer's own invoices only.
  it('sums the posted invoices by month and payment status as the list shows them, for the same viewer and dates', async () => {
    const seller: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
    // The seller's own scope: the invoices of the order they made (owner), not any other user's.
    const counter: Principal = { ...seller, ownScope: ['sales:read'] };
    await owners(su, seller);
    // An invoice is dated on its delivery's day, so each month's edge day has a delivery of its own.
    const at = await setup({ stock: '6', stockRate: '100', ordered: '4', rate: '1000', delivered: '4', maker: seller, on: '2026-11-30' });
    const next = await setup({ stock: '2', stockRate: '100', ordered: '1', rate: '1000', delivered: '1', maker: seller, on: '2026-12-01' });
    const out = await inBooks(async (ctx) => {
      const a = await post(ctx, at, '1', { businessDate: '2026-11-30' });
      await post(ctx, at, '1', { businessDate: '2026-11-30' });
      await post(ctx, next, '1', { businessDate: '2026-12-01' });
      const gone = await post(ctx, at, '1', { businessDate: '2026-11-30' });
      await cancelInvoiceNow(ctx, { id: gone.id, businessDate: '2026-12-01', reason: 'Billed in error' });
      const bank = (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
      const receipt = await recordPayment(ctx, { kind: 'receipt', partyId: at.partyId, businessDate: '2026-11-30', amount: m('500'), accountId: bank });
      await allocatePayment(ctx, { id: receipt.id, businessDate: '2026-11-30', lines: [{ documentTable: 'invoices', documentId: a.id, amount: m('500') }] });
      // What the list says, summed here: posted rows only, by month and by the status the list gives each.
      const listed = async (dates?: { from: string; to: string }) => {
        const rows: { businessDate: string; total: string; paymentStatus: string | null }[] = [];
        for (let next: string | undefined; ;) {
          const page = await listInvoicesPage(ctx, { limit: 100, filter: { status: 'posted', ...(dates === undefined ? {} : { dates }) }, ...(next === undefined ? {} : { after: next }) });
          rows.push(...page.items);
          if (page.next === null) break;
          next = page.next;
        }
        const months = [...new Set(rows.map((r) => r.businessDate.slice(0, 7)))].toSorted();
        return months.map((month) => {
          const own = rows.filter((r) => r.businessDate.startsWith(month));
          const by = (s: string) => own.filter((r) => r.paymentStatus === s).reduce((n, r) => n + Number(r.total), 0).toFixed(2);
          return { month, count: own.length, total: own.reduce((n, r) => n + Number(r.total), 0).toFixed(2),
            byStatus: { not_paid: by('not_paid'), partially_paid: by('partially_paid'), paid: by('paid'), reversed: by('reversed') } };
        });
      };
      // Every test's invoices are rolled back, so these are the only posted ones the viewer can see.
      const mine = (r: Awaited<ReturnType<typeof salesDashboard>>) => r.months.map(({ month, count, total, byStatus }) => ({ month, count, total, byStatus }));
      const whole = { from: '2026-11-01', to: '2026-12-31' };
      const edge = { from: '2026-11-30', to: '2026-11-30' };
      return { all: [mine(await salesDashboard(ctx, { dates: whole })), await listed(whole)], edge: [mine(await salesDashboard(ctx, { dates: edge })), await listed(edge)] };
    }, counter);
    expect(out.all[0]).toEqual(out.all[1]);
    expect(out.edge[0]).toEqual(out.edge[1]);
    expect(out.all[0]?.map((x) => x.month)).toEqual(['2026-11', '2026-12']);
    // The cancelled invoice is out; the 30th is in the edge range, the 1st is not.
    expect([out.all[0]?.[0]?.count, out.all[0]?.[1]?.count, out.edge[0]?.length]).toEqual([2, 1, 1]);
    expect(out.all[0]?.[0]?.byStatus).toMatchObject({ partially_paid: '1050.00', not_paid: '1050.00' });
  });

  // F10 (RAD-114, ADR-007 §6): cancelled on a later day, its entry mirrored on that day, so the cost is back in GDNI and
  // the delivery is open to invoice again; never twice, and not while a receipt is applied to it (RC-126).
  it('cancels an invoice with a mirror entry on its day, opening its delivery again', async () => {
    const at = await setup({ stock: '4', stockRate: '61250', ordered: '1', rate: '80000', delivered: '1' });
    const later = '2026-11-16';
    const out = await inBooks(async (ctx) => {
      const posted = await post(ctx, at, '1');
      const early = await failure(cancelInvoiceNow(ctx, { id: posted.id, businessDate: '2026-11-14', reason: 'Billed in error' }));
      await cancelInvoiceNow(ctx, { id: posted.id, businessDate: later, reason: 'Billed in error' });
      const page = await journalPage(ctx, { limit: 100, filter: { from: later, to: later, kind: 'invoice' } });
      const mirror = page.items.find((e) => e.source.id === posted.id);
      const lines = mirror === undefined ? [] : (await journalEntryById(ctx, { id: mirror.id })).lines
        .map((l) => `${l.account.name} ${l.debit} ${l.credit}`);
      const again = await failure(cancelInvoiceNow(ctx, { id: posted.id, businessDate: later, reason: 'Twice' }));
      const open = (await listToInvoicePage(ctx, { limit: 50, filter: { partyId: at.partyId } })).items.map((d) => d.toInvoice);
      return { early, status: (await getInvoiceById(ctx, { id: posted.id })).status, reverses: mirror?.reversesEntryId !== null, lines, again, open };
    });
    expect(out).toEqual({ early: 'date_before_source', status: 'cancelled', reverses: true,
      lines: ['Debtors 0.00 84000.00', 'Sales 80000.00 0.00', 'Output CGST 2000.00 0.00', 'Output SGST 2000.00 0.00',
        'Cost of Goods Sold 0.00 61250.00', 'Goods Delivered Not Invoiced 61250.00 0.00'],
      again: 'wrong_status', open: ['84000.00'] });
  });

  it('refuses to cancel an invoice while a receipt is applied to it, and never touches the receipt', async () => {
    const at = await setup({ stock: '1', stockRate: '100', ordered: '1', rate: '1000', delivered: '1' });
    const out = await inBooks(async (ctx) => {
      const invoice = await post(ctx, at, '1');
      const bank = (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
      const receipt = await recordPayment(ctx, { kind: 'receipt', partyId: at.partyId, businessDate: DATE, amount: m('500'), accountId: bank });
      await allocatePayment(ctx, { id: receipt.id, businessDate: DATE, lines: [{ documentTable: 'invoices', documentId: invoice.id, amount: m('500') }] });
      return [await failure(cancelInvoiceNow(ctx, { id: invoice.id, businessDate: DATE, reason: 'Billed in error' })), receipt.status];
    });
    expect(out).toEqual(['still_applied', 'posted']);
  });

  // ADR-007 §7 (the architect on RAD-113): an invoice is owned by the owner its deliveries share, else by its maker.
  // An invoicer holding sales:read over their own bills a salesperson's delivery: the invoice is the salesperson's, so
  // the invoicer can't open it; a mixed invoice stays the invoicer's.
  it('is owned by its deliveries’ shared owner, else by its maker', async () => {
    const seller: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
    const counter: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS, ownScope: ['sales:read'] };
    await owners(su, seller, counter);
    const at = await setup({ stock: '3', stockRate: '100', ordered: '2', rate: '1000', delivered: '2', maker: seller });
    const theirs = await alsoFor(at, '1', counter);
    const out = await inBooks(async (ctx) => {
      const sellers = await post(ctx, at, '1');
      const { id: mixed } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }, { deliveryLineId: theirs, qty: q('1') }] });
      // The mixed invoice is the invoicer's, but the salesperson's delivery and order on it are not named (RAD-246).
      return [await failure(getInvoiceById(ctx, { id: sellers.id })), (await getInvoiceById(ctx, { id: mixed })).deliveries.length];
    }, counter);
    expect(out).toEqual(['not_found', 1]);
  });

  // ADR-005 §2, §7b, as the superuser: a posted invoice's lines never change (RA004), and its header, consistent in
  // itself, must match its lines at commit (RA006).
  it('refuses a change to a posted invoice’s lines, and a header that doesn’t match its lines at commit', async () => {
    const at = await setup({ stock: '1', stockRate: '100', ordered: '1', rate: '1000', delivered: '1' });
    const c = await su.connect();
    // A draft and its one line (1,000.00 at 5%, 1,050.00), posted with the header's figures given, then `more`.
    const attempt = async (header: { cgst: string; total: string }, more = '') => {
      await c.query('begin');
      try {
        await c.query("set local app.principal = 'system:test'");
        const { rows: [inv] } = await c.query<{ id: string }>(`insert into radcore.invoices (party_id, owner, business_date)
          values ($1, 'system:test', '${DATE}') returning id`, [at.partyId]);
        await c.query(`insert into radcore.invoice_lines (invoice_id, line_no, delivery_line_id, item_id, qty, rate, hsn, gst_rate,
          gst_rate_source, supply_kind, taxable, cgst, sgst, igst, cess_ad_valorem, cess_per_unit_amount, line_total, cost, delivery_taxable, delivery_gst)
          values ($1, 1, $2, $3, 1, 1000, '8716', 5, 'Test', 'taxable', 1000, 25, 25, 0, 0, 0, 1050, 100, 1000, 50)`, [inv?.id, at.deliveryLineId, at.itemId]);
        await c.query(`update radcore.invoices set status = 'posted', number = $2, issuer_gstin = '27AAPFU0939F1ZV', place_of_supply = '27',
          taxable = 1000, cgst = $3, sgst = $3, total = $4 where id = $1`, [inv?.id, `T/${tag()}`, header.cgst, header.total]);
        if (more !== '') await c.query(more, [inv?.id]);
        await c.query('set constraints all immediate');
        return 'ok';
      } catch (e) {
        return `${(e as { code?: string }).code}:${(e as { constraint?: string }).constraint ?? ''}`;
      } finally {
        await c.query('rollback');
      }
    };
    try {
      expect(await attempt({ cgst: '25', total: '1050' })).toBe('ok');
      expect(await attempt({ cgst: '30', total: '1060' })).toBe('RA006:invoice_lines_total');
      expect(await attempt({ cgst: '25', total: '1050' }, 'update radcore.invoice_lines set qty = 2 where invoice_id = $1')).toMatch(/^RA004:/);
    } finally {
      c.release();
    }
  });
});
