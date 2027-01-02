// RAD-278 (D-055) on a real PostgreSQL, as the runtime login: what credit notes do to an agent's commission, on the
// invoice's own terms, whatever the agent's rate has since become.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear, reverseCreditApplication, setCreditTerms } from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { decideApproval, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addCreditNote, addDelivery, addInvoice, addOrder, askCreditNoteApproval, cancelCreditNoteNow, commissionsOfMonth, confirmOrderNow,
  creditNoteApprovalSpec, getDeliveryById, getInvoiceById, getOrderById, listAgentsByName, postDeliveryNow, postInvoiceNow, saveAgentRate,
} from '@radcore/lib-sales';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actingAs } from './invoice-fixture.ts';
import { owners } from './owner-fixture.ts';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write',
  'credit_notes:write', 'credit_notes:cancel', 'parties:write', 'parties:manage', 'items:write', 'locations:write', 'gst:write',
  'agents:read', 'agents:write', 'payments:write'] };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const m = (s: string) => moneyString().parse(s);
const blank = { gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null,
  city: null, pincode: null };

describe.skipIf(!url || !superUrl)('commission and credit notes', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const db = createDatabase(pool);
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, staff, randomUUID(), fn);

  /** A posted invoice for `count` scooters at 50.00 each, naming a new agent on these terms. */
  async function sold(basis: 'percent' | 'fixed', figure: string, count: number) {
    const serials = Array.from({ length: count }, () => `SN${tag()}`);
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: customerId } = await addParty(ctx, { ...blank, name: `Party ${tag()}`, kinds: ['customer'] });
      const { id: agentId } = await addParty(ctx, { ...blank, name: `Agent ${tag()}`, kinds: ['supplier'] });
      await setCreditTerms(ctx, { id: customerId, creditDays: 30, creditLimit: m('10000'), reason: 'Test' });
      await saveAgentRate(ctx, { partyId: agentId, basis, figure: m(figure), active: true, version: null });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8711${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `SC-${tag()}`, name: 'Scooter', categoryId, hsn, unit: 'NOS', barcode: null,
        serialised: true, hasChassis: true });
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Store ${tag()}`, kind: 'store' });
      const { id: rejectsId } = await addPlace(ctx, { code: `L${tag()}`, name: `Rejects ${tag()}`, kind: 'rejected' });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId, locationId: placeId,
        qty: q(String(count)), rate: unitPriceString().parse('30'), batches: [{ batchNo: 'B1', qty: q(String(count)) }],
        units: serials.map((serialNo) => ({ serialNo, chassisNo: `MA2${tag()}` })) }] });
      return { customerId, agentId, itemId, placeId, rejectsId };
    });
    await priceListFrom(su, DATE, { [made.itemId]: '50' }, { partyId: made.customerId });
    const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [made.itemId]);
    const invoice = await run(async (ctx) => {
      const { id: orderId } = await addOrder(ctx, { partyId: made.customerId, businessDate: DATE, notes: null, agentId: made.agentId,
        lines: [{ itemId: made.itemId, qty: q(String(count)), rate: unitPriceString().parse('50'), discountPercent: percentString({ max: '100' }).parse('0') }] });
      await confirmOrderNow(ctx, { id: orderId });
      const orderLineId = (await getOrderById(ctx, { id: orderId })).lines[0]!.id;
      const { id: deliveryId } = await addDelivery(ctx, { orderId, locationId: made.placeId, businessDate: DATE, notes: null,
        lines: [{ orderLineId, qty: q(String(count)), batches: [{ batchId: batch!.id, qty: q(String(count)) }], serials }] });
      await postDeliveryNow(ctx, { id: deliveryId });
      const deliveryLineId = (await getDeliveryById(ctx, { id: deliveryId })).lines[0]!.id;
      const { id } = await addInvoice(ctx, { partyId: made.customerId, businessDate: DATE, notes: null, lines: [{ deliveryLineId, qty: q(String(count)) }] });
      await postInvoiceNow(ctx, { id });
      return { id, lineId: (await getInvoiceById(ctx, { id })).lines[0]!.id };
    });
    return { ...made, invoice, serials, batchId: batch!.id };
  }
  type Sold = Awaited<ReturnType<typeof sold>>;

  beforeAll(() => owners(su, staff));

  /** Call before the request: an account newer than a request can't decide it. */
  async function newApprover(): Promise<Principal> {
    const { rows: [user] } = await pool.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Approver', 'accounts' from p returning id`,
    [`commission-${randomUUID()}@example.test`]);
    return { kind: 'user', userId: user!.id, permissions: ['credit_notes:approve'], role: 'accounts' };
  }

  /** Asked by staff, approved by someone else, which posts it. */
  async function post(ctx: Ctx, noteId: string, approver: Principal) {
    const asked = await askCreditNoteApproval(ctx, { id: noteId });
    await decideApproval(await actingAs(ctx, approver), creditNoteApprovalSpec, asked.id, { decision: 'approve', versionHash: asked.versionHash });
    await actingAs(ctx, staff);
    return noteId;
  }
  const priceCut = async (s: Sold) => { const approver = await newApprover(); return run(async (ctx) => post(ctx, (await addCreditNote(ctx, { invoiceId: s.invoice.id, kind: 'value', businessDate: DATE,
    locationId: null, reason: 'Discount agreed', refund: null, lines: [{ invoiceLineId: s.invoice.lineId, taxable: m('10') }] })).id, approver)); };
  const oneBack = async (s: Sold) => { const approver = await newApprover(); return run(async (ctx) => post(ctx, (await addCreditNote(ctx, { invoiceId: s.invoice.id, kind: 'goods', businessDate: DATE,
    locationId: s.rejectsId, reason: 'Came back unused', refund: null,
    lines: [{ invoiceLineId: s.invoice.lineId, qty: q('1'), batches: [{ batchId: s.batchId, qty: q('1') }], serials: [s.serials[0]!], conditions: [{ serialNo: s.serials[0]!, condition: 'used' }] }] })).id, approver)); };
  const mine = async (s: Sold) => {
    const found = (await run((ctx) => commissionsOfMonth(ctx, { month: DATE.slice(0, 7) }))).items.find((a) => a.partyId === s.agentId)!;
    return { total: found.total, amounts: found.rows.map((r) => r.amount) };
  };

  it('takes a percentage back on a price cut and on goods, at the invoice’s rate, and restores a cancelled note', async () => {
    const s = await sold('percent', '10', 1);
    const { version } = (await run(listAgentsByName)).items.find((a) => a.partyId === s.agentId)!;
    await run((ctx) => saveAgentRate(ctx, { partyId: s.agentId, basis: 'percent', figure: m('20'), active: true, version }));
    const cut = await priceCut(s);
    expect(await mine(s)).toEqual({ total: '4.00', amounts: ['5.00', '-1.00'] });
    // Posting set it against the invoice: that comes off before the note can be cancelled.
    const { rows: [applied] } = await su.query<{ id: string }>("select id from radcore.credit_applications where credit_id = $1", [cut]);
    await run((ctx) => reverseCreditApplication(ctx, { id: applied!.id, businessDate: DATE, reason: 'Raised in error' }));
    await run((ctx) => cancelCreditNoteNow(ctx, { id: cut, businessDate: DATE, reason: 'Raised in error' }));
    expect(await mine(s)).toEqual({ total: '5.00', amounts: ['5.00', '-1.00', '1.00'] });
    await oneBack(s);
    expect(await mine(s)).toEqual({ total: '0.00', amounts: ['5.00', '-1.00', '1.00', '-5.00'] });
  });

  it('pays a fixed amount per scooter, taken back only with the goods', async () => {
    const s = await sold('fixed', '3', 2);
    expect(await mine(s)).toEqual({ total: '6.00', amounts: ['6.00'] });
    // The cut shows on the list, for the value it takes off, and takes nothing from a fixed amount.
    await priceCut(s);
    expect(await mine(s)).toEqual({ total: '6.00', amounts: ['6.00', '0.00'] });
    await oneBack(s);
    expect(await mine(s)).toEqual({ total: '3.00', amounts: ['6.00', '0.00', '-3.00'] });
  });
});
