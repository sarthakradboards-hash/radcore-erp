// RAD-278 (D-055, slice 2) on a real PostgreSQL, as the runtime login: a supplier becomes an agent with a rate; the agent
// is picked from names alone by whoever makes sales; an order keeps it through a change that leaves it out, and its invoice
// takes it.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, allocatePayment, openFinancialYear, recordPayment, reverseAllocation, setCreditTerms } from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addDelivery, addInvoice, addOrder, agentNames, cancelInvoiceNow, changeInvoice, commissionsOfMonth, postInvoiceNow, changeOrder, confirmOrderNow, getDeliveryById, getInvoiceById, getOrderById, listAgentsByName,
  postDeliveryNow, saveAgentRate,
} from '@radcore/lib-sales';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { priceListFrom } from './price-list-fixture.ts';
import { owners } from './owner-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'parties:write', 'parties:manage', 'items:write', 'locations:write', 'gst:write'];
const person = (more: string[]): Principal => ({ kind: 'user', userId: randomUUID(), permissions: [...KEYS, ...more], ownScope: [] });
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const line = (itemId: string) => ({ itemId, qty: q('1'), rate: unitPriceString().parse('50'), discountPercent: percentString({ max: '100' }).parse('0') });

describe.skipIf(!url || !superUrl)('naming an agent on a sale', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const db = createDatabase(pool);
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const owner = person(['agents:read', 'agents:write']);
  const counter = person([]);
  beforeAll(() => owners(su, owner, counter));
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = owner) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const party = (kinds: ['customer'] | ['supplier']) => run((ctx) => addParty(ctx, { name: `Party ${tag()}`, kinds, gstin: null, pan: null,
    composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null }));

  it('keeps a sale’s agent from its order to its invoice, picked from names alone', async () => {
    const { id: customerId } = await party(['customer']);
    const { id: agentId } = await party(['supplier']);
    const rate = { partyId: agentId, basis: 'percent', figure: moneyString().parse('2.5'), active: true, version: null } as const;
    const version = async () => (await run(listAgentsByName)).items.find((a) => a.partyId === agentId)!.version;
    expect(await code(run((ctx) => saveAgentRate(ctx, { ...rate, partyId: customerId })))).toBe('not_a_supplier');
    await run((ctx) => setCreditTerms(ctx, { id: customerId, creditDays: 30, creditLimit: moneyString().parse('10000'), reason: 'Test' }));
    await run((ctx) => saveAgentRate(ctx, rate));
    const seen = await version();
    await run((ctx) => saveAgentRate(ctx, { ...rate, figure: moneyString().parse('3'), version: seen }));
    expect((await run(listAgentsByName)).items.find((a) => a.partyId === agentId)).toMatchObject({ basis: 'percent', figure: '3.00', active: true });

    const { itemId, placeId } = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `AG-${tag()}`, name: 'Battery pack', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false });
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Store ${tag()}`, kind: 'store' });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE,
        ins: [{ itemId, locationId: placeId, qty: q('5'), rate: unitPriceString().parse('30'), batches: [{ batchNo: 'B1', qty: q('5') }] }] });
      return { itemId, placeId };
    });
    await priceListFrom(su, DATE, { [itemId]: '50' }, { partyId: customerId });
    const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [itemId]);
    const order = { partyId: customerId, businessDate: DATE, notes: null, lines: [line(itemId)] };
    // Whoever makes a sale picks from names alone: no rate, no phone. 
    const picked = (await run(agentNames, counter)).items.find((a) => a.id === agentId);
    expect(Object.keys(picked!).toSorted()).toEqual(['id', 'name']);
    const { id } = await run((ctx) => addOrder(ctx, { ...order, agentId }), counter);
    // A change that leaves the agent out keeps it.
    await run((ctx) => changeOrder(ctx, { id, ...order }), counter);
    expect((await run((ctx) => getOrderById(ctx, { id }))).agent?.id).toBe(agentId);

    await run((ctx) => confirmOrderNow(ctx, { id }));
    const [orderLine] = (await run((ctx) => getOrderById(ctx, { id }))).lines;
    const { id: deliveryId } = await run((ctx) => addDelivery(ctx, { orderId: id, locationId: placeId, businessDate: DATE, notes: null,
      lines: [{ orderLineId: orderLine!.id, qty: q('1'), batches: [{ batchId: batch!.id, qty: q('1') }], serials: [] }] }));
    await run((ctx) => postDeliveryNow(ctx, { id: deliveryId }));
    const [sent] = (await run((ctx) => getDeliveryById(ctx, { id: deliveryId }))).lines;
    const billed = await run((ctx) => addInvoice(ctx, { partyId: customerId, businessDate: DATE, notes: null,
      lines: [{ deliveryLineId: sent!.id, qty: q('1') }] }), counter);
    const invoice = await run((ctx) => getInvoiceById(ctx, { id: billed.id }));
    expect(invoice.agent?.id).toBe(agentId);

    // Switched off, it stays where it's named but can't be newly named.
    const now = await version();
    await run((ctx) => saveAgentRate(ctx, { ...rate, active: false, version: now }));
    expect((await run(agentNames, counter)).items.some((a) => a.id === agentId)).toBe(false);
    await run((ctx) => changeInvoice(ctx, { id: billed.id, partyId: customerId, businessDate: DATE, notes: null,
      lines: [{ deliveryLineId: invoice.lines[0]!.deliveryLineId, qty: q('1') }] }));
    expect((await run((ctx) => getInvoiceById(ctx, { id: billed.id }))).agent?.id).toBe(agentId);
    expect(await code(run((ctx) => addOrder(ctx, { ...order, agentId })))).toBe('not_an_agent');
    // Posted: a battery is no scooter, so the agent earns nothing on it.
    await run((ctx) => postInvoiceNow(ctx, { id: billed.id }), counter);
    expect((await run((ctx) => commissionsOfMonth(ctx, { month: DATE.slice(0, 7) }))).items.filter((a) => a.partyId === agentId)).toEqual([]);
  });
});

describe.skipIf(!url || !superUrl)('commission on a scooter', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const db = createDatabase(pool);
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const owner = person(['agents:read', 'agents:write', 'invoices:cancel', 'payments:write']);
  beforeAll(() => owners(su, owner));
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, owner, randomUUID(), fn);
  const blank = { gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null,
    city: null, pincode: null };

  it('is worked out as the invoice posts, due once the customer pays, and taken back when it is cancelled', async () => {
    const serialNo = `SN${tag()}`;
    const { customerId, agentId, itemId, placeId } = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: customerId } = await addParty(ctx, { ...blank, name: `Party ${tag()}`, kinds: ['customer'] });
      const { id: agentId } = await addParty(ctx, { ...blank, name: `Agent ${tag()}`, kinds: ['supplier'] });
      await setCreditTerms(ctx, { id: customerId, creditDays: 30, creditLimit: moneyString().parse('10000'), reason: 'Test' });
      await saveAgentRate(ctx, { partyId: agentId, basis: 'percent', figure: moneyString().parse('10'), active: true, version: null });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8711${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `SC-${tag()}`, name: 'Scooter', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: true, hasChassis: true });
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Store ${tag()}`, kind: 'store' });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId, locationId: placeId,
        qty: q('1'), rate: unitPriceString().parse('30'), batches: [{ batchNo: 'B1', qty: q('1') }], units: [{ serialNo, chassisNo: `MA2${tag()}` }] }] });
      return { customerId, agentId, itemId, placeId };
    });
    await priceListFrom(su, DATE, { [itemId]: '50' }, { partyId: customerId });
    const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [itemId]);
    const { id: orderId } = await run((ctx) => addOrder(ctx, { partyId: customerId, businessDate: DATE, notes: null, agentId, lines: [line(itemId)] }));
    await run((ctx) => confirmOrderNow(ctx, { id: orderId }));
    const [orderLine] = (await run((ctx) => getOrderById(ctx, { id: orderId }))).lines;
    const { id: deliveryId } = await run((ctx) => addDelivery(ctx, { orderId, locationId: placeId, businessDate: DATE, notes: null,
      lines: [{ orderLineId: orderLine!.id, qty: q('1'), batches: [{ batchId: batch!.id, qty: q('1') }], serials: [serialNo] }] }));
    await run((ctx) => postDeliveryNow(ctx, { id: deliveryId }));
    const [sent] = (await run((ctx) => getDeliveryById(ctx, { id: deliveryId }))).lines;
    const { id: invoiceId } = await run((ctx) => addInvoice(ctx, { partyId: customerId, businessDate: DATE, notes: null,
      lines: [{ deliveryLineId: sent!.id, qty: q('1') }] }));
    await run((ctx) => postInvoiceNow(ctx, { id: invoiceId }));
    const mine = async () => (await run((ctx) => commissionsOfMonth(ctx, { month: DATE.slice(0, 7) }))).items.find((a) => a.partyId === agentId);
    expect(await mine()).toMatchObject({ total: '5.00', rows: [{ invoiceId, value: '50.00', basis: 'percent', amount: '5.00' }] });
    const { rows: logged } = await su.query<{ changed: Record<string, unknown> }>("select changed from radcore.audit_log where table_name = 'commissions' and changed->>'invoice_id' like $1",
      [`%${invoiceId}%`]);
    expect(JSON.stringify(logged.map((r) => [r.changed['rate'], r.changed['amount']]))).toContain('[redacted]');
    expect(JSON.stringify(logged.map((r) => [r.changed['rate'], r.changed['amount']]))).not.toMatch(/\d\.\d/);
    // Due only once the invoice is paid in full, and no longer once the money is taken off it.
    expect(await mine()).toMatchObject({ due: '0.00', rows: [{ customerPaid: false }] });
    const { rows: [bank] } = await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'");
    const total = moneyString().parse((await run((ctx) => getInvoiceById(ctx, { id: invoiceId }))).total);
    const receipt = await run((ctx) => recordPayment(ctx, { kind: 'receipt', partyId: customerId, businessDate: DATE, amount: total, accountId: bank!.id }));
    await run((ctx) => allocatePayment(ctx, { id: receipt.id, businessDate: DATE, lines: [{ documentTable: 'invoices', documentId: invoiceId, amount: total }] }));
    expect(await mine()).toMatchObject({ due: '5.00', rows: [{ customerPaid: true }] });
    const { rows: [applied] } = await su.query<{ id: string }>('select id from radcore.payment_allocations where payment_id = $1', [receipt.id]);
    await run((ctx) => reverseAllocation(ctx, { id: applied!.id, businessDate: DATE, reason: 'Test' }));
    expect(await mine()).toMatchObject({ due: '0.00' });
    await run((ctx) => cancelInvoiceNow(ctx, { id: invoiceId, businessDate: DATE, reason: 'Test' }));
    expect(await mine()).toMatchObject({ total: '0.00', rows: [{ amount: '5.00', customerPaid: null }, { amount: '-5.00', customerPaid: null }] });
  });
});
