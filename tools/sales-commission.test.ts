// RAD-278 (D-055) on a real PostgreSQL, as the runtime login: what credit notes do to an agent's commission, on the
// invoice's own terms, whatever the agent's rate has since become.
import { randomBytes, randomUUID } from 'node:crypto';
import { addExpenseCategory, addParty, allocatePayment, applyCredit, openFinancialYear, recordPayment, reverseAllocation, reverseCreditApplication, setCreditTerms } from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { loadConfig, decideApproval, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addCreditNote, addDelivery, addInvoice, addOrder, askCreditNoteApproval, cancelCreditNoteNow, cancelInvoiceNow, commissionsOfMonth, confirmOrderNow,
  creditNoteApprovalSpec, getDeliveryById, getInvoiceById, getOrderById, listAgentsByName, postDeliveryNow, postInvoiceNow, saveAgentRate,
} from '@radcore/lib-sales';
import { addBill, cancelBillNow, changeBill, dropBill, getBillById, postBillNow } from '@radcore/lib-purchasing';
import { commissionBill, commissionBills } from '@radcore/lib-service';
import { createApp, listen } from '../apps/api/src/app.ts';
import serviceRoutes from '../apps/api/src/routes/service.ts';
import { invoicesPaid } from '../packages/lib-sales/src/services/commission-paid.ts';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { testSettings } from '@radcore/test-helpers';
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
  'agents:read', 'agents:write', 'payments:write', 'bills:write', 'purchasing:read', 'cost:read', 'invoices:cancel', 'accounts:write'] };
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
  async function sold(basis: 'percent' | 'fixed', figure: string, count: number, buyer?: string) {
    const serials = Array.from({ length: count }, () => `SN${tag()}`);
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const customerId = buyer ?? (await addParty(ctx, { ...blank, name: `Party ${tag()}`, kinds: ['customer'] })).id;
      const { id: agentId } = await addParty(ctx, { ...blank, name: `Agent ${tag()}`, kinds: ['supplier'] });
      if (buyer === undefined) await setCreditTerms(ctx, { id: customerId, creditDays: 30, creditLimit: m('10000'), reason: 'Test' });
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
    // A party is sold from one list: a repeat buyer's moves to the new one.
    if (buyer !== undefined) await su.query("with p as (select set_config('app.principal', 'system:test', true)) delete from radcore.party_price_lists using p where party_id = $1", [buyer]);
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

  it('takes a credit note after billing off the next bill', async () => {
    const s = await sold('percent', '10', 1);
    const { rows: [bank] } = await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'");
    await run(async (ctx) => {
      const total = m((await getInvoiceById(ctx, { id: s.invoice.id })).total);
      const taken = await recordPayment(ctx, { kind: 'receipt', partyId: s.customerId, businessDate: DATE, amount: total, accountId: bank!.id });
      await allocatePayment(ctx, { id: taken.id, businessDate: DATE, lines: [{ documentTable: 'invoices', documentId: s.invoice.id, amount: total }] });
    });
    const make = (n: string) => run((ctx) => commissionBill(ctx, { partyId: s.agentId, month: DATE.slice(0, 7), supplierInvoiceNumber: n,
      supplierInvoiceDate: DATE, hsn: '9961' }));
    // No month that hasn't begun; and the agent's own number used twice is the duplicate, by name.
    await expect(run((ctx) => commissionBill(ctx, { partyId: s.agentId, month: '2099-06', supplierInvoiceNumber: 'D-0', supplierInvoiceDate: DATE,
      hsn: '9961' }))).rejects.toMatchObject({ code: 'date_in_future' });
    await run((ctx) => addBill(ctx, { supplierId: s.agentId, businessDate: DATE, supplierInvoiceNumber: 'D-9', supplierInvoiceDate: DATE,
      supplierGstin: null, statedTotal: m('1'), fileId: null, notes: null,
      lines: [{ kind: 'charge', charge: 'other', description: 'Commission', hsn: '9961', amount: m('1') }] }));
    // Through the real route, which is what maps the database's refusal.
    const config = loadConfig(testSettings(), 'api');
    const app = createApp(config, { info: () => undefined, error: () => undefined }, { db, authenticate: async () => staff, routes: serviceRoutes });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/agents/${s.agentId}/bill`, { method: 'POST',
        headers: { 'content-type': 'application/json', origin: config.publicOrigin, 'sec-fetch-site': 'same-origin', 'idempotency-key': randomUUID() },
        body: JSON.stringify({ month: DATE.slice(0, 7), supplierInvoiceNumber: 'D-9', supplierInvoiceDate: DATE, hsn: '9961' }) });
      expect(await res.json()).toMatchObject({ code: 'duplicate_bill' });
    } finally {
      await server.stop();
    }
    // A later month once billed, an earlier one isn't drafted until that draft is gone.
    const { id: later } = await run((ctx) => commissionBill(ctx, { partyId: s.agentId, month: '2026-12', supplierInvoiceNumber: 'D-0',
      supplierInvoiceDate: DATE, hsn: '9961' }));
    await expect(make('D-1')).rejects.toMatchObject({ code: 'later_month_billed' });
    await run((ctx) => dropBill(ctx, { id: later }));
    await make('D-1');
    await priceCut(s);
    await expect(make('D-2')).rejects.toMatchObject({ code: 'nothing_to_bill', message: expect.stringContaining('-₹1.00') });
  });

  it('counts credit from another, paid sale as the customer’s payment, and no other credit', async () => {
    const { rows: [bank] } = await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'");
    const customerPaid = async (s: Sold) => (await run((ctx) => commissionsOfMonth(ctx, { month: DATE.slice(0, 7) }))).items
      .find((a) => a.partyId === s.agentId)!.rows.map((r) => r.customerPaid);
    const totalOf = async (id: string) => m((await run((ctx) => getInvoiceById(ctx, { id }))).total);
    const useOn = async (noteId: string, invoiceId: string) => {
      const amount = await totalOf(invoiceId);
      await run((ctx) => applyCredit(ctx, { creditTable: 'credit_notes', creditId: noteId, documentTable: 'invoices', documentId: invoiceId,
        amount, businessDate: DATE }));
    };
    // Paid, then returned: the credit is the customer's money.
    const first = await sold('percent', '10', 1);
    const amount = await totalOf(first.invoice.id);
    const receipt = await run(async (ctx) => {
      const taken = await recordPayment(ctx, { kind: 'receipt', partyId: first.customerId, businessDate: DATE, amount, accountId: bank!.id });
      await allocatePayment(ctx, { id: taken.id, businessDate: DATE, lines: [{ documentTable: 'invoices', documentId: first.invoice.id, amount }] });
      return taken.id;
    });
    const credit = await oneBack(first);
    const second = await sold('percent', '10', 1, first.customerId);
    await useOn(credit, second.invoice.id);
    expect(await customerPaid(second)).toEqual([true]);
    // Asked for alone or beside the sale it leans on, the answer is the same; and it falls with that sale's payment.
    const judged = async (...of: string[]) => (await run((ctx) => invoicesPaid(ctx, of))).paid.has(second.invoice.id);
    expect([await judged(second.invoice.id), await judged(first.invoice.id, second.invoice.id)]).toEqual([true, true]);
    const { rows: [paidFirst] } = await su.query<{ id: string }>('select id from radcore.payment_allocations where payment_id = $1', [receipt]);
    await run((ctx) => reverseAllocation(ctx, { id: paidFirst!.id, businessDate: DATE, reason: 'Test' }));
    expect(await customerPaid(second)).toEqual([false]);
    // A return on a sale nobody paid for settles it, which is no payment; moved to another sale, neither is it there.
    const unpaid = await sold('percent', '10', 1);
    const own = await oneBack(unpaid);
    expect(await customerPaid(unpaid)).toEqual([false, false]);
    const { rows: [applied] } = await su.query<{ id: string }>('select id from radcore.credit_applications where credit_id = $1', [own]);
    await run((ctx) => reverseCreditApplication(ctx, { id: applied!.id, businessDate: DATE, reason: 'Moved' }));
    const other = await sold('percent', '10', 1, unpaid.customerId);
    await useOn(own, other.invoice.id);
    expect(await customerPaid(other)).toEqual([false]);
    // Two sales settled only by each other's notes: neither was paid.
    const back = await oneBack(other);
    const { rows: [self] } = await su.query<{ id: string }>(`select id from radcore.credit_applications a where credit_id = $1
      and direction = 'apply' and not exists (select 1 from radcore.credit_applications r where r.reverses_id = a.id)`, [back]);
    if (self !== undefined) await run((ctx) => reverseCreditApplication(ctx, { id: self.id, businessDate: DATE, reason: 'Moved' }));
    await useOn(back, unpaid.invoice.id);
    expect((await run((ctx) => invoicesPaid(ctx, [unpaid.invoice.id, other.invoice.id]))).paid.size).toBe(0);
  });

  it('goes on a draft bill once the customer has paid, on one live bill at a time', async () => {
    const s = await sold('percent', '10', 1);
    const make = (n: string) => run((ctx) => commissionBill(ctx, { partyId: s.agentId, month: DATE.slice(0, 7), supplierInvoiceNumber: n,
      supplierInvoiceDate: DATE, hsn: '9961' }));
    await expect(make('C-1')).rejects.toMatchObject({ code: 'nothing_to_bill' });
    const { rows: [bank] } = await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'");
    const pay = async () => {
      const receipt = await run(async (ctx) => {
        const total = m((await getInvoiceById(ctx, { id: s.invoice.id })).total);
        const taken = await recordPayment(ctx, { kind: 'receipt', partyId: s.customerId, businessDate: DATE, amount: total, accountId: bank!.id });
        await allocatePayment(ctx, { id: taken.id, businessDate: DATE, lines: [{ documentTable: 'invoices', documentId: s.invoice.id, amount: total }] });
        return taken.id;
      });
      return (await su.query<{ id: string }>('select id from radcore.payment_allocations where payment_id = $1', [receipt])).rows[0]!.id;
    };
    const applied = await pay();
    const stands = async () => (await run((ctx) => commissionBills(ctx, { month: DATE.slice(0, 7) }))).items.find((a) => a.partyId === s.agentId);
    expect(await stands()).toMatchObject({ due: '5.00', billed: '0.00', left: '5.00', laterMonth: null });
    const { id } = await make('C-1');
    expect(await stands()).toMatchObject({ due: '5.00', billed: '5.00', left: '0.00' });
    expect(await run((ctx) => getBillById(ctx, { id }))).toMatchObject({ status: 'draft', supplierInvoiceNumber: 'C-1', statedTotal: '0.00' });
    await expect(make('C-2')).rejects.toMatchObject({ code: 'nothing_to_bill' });
    // A draft thrown away frees its rows.
    await run((ctx) => dropBill(ctx, { id }));
    const second = (await make('C-3')).id;
    expect(second).not.toBe(id);
    // The payment reversed after billing: what was billed comes off, so the month is negative and no bill is made.
    await run((ctx) => reverseAllocation(ctx, { id: applied, businessDate: DATE, reason: 'Test' }));
    await expect(make('C-4')).rejects.toMatchObject({ code: 'nothing_to_bill', message: expect.stringContaining('-₹5.00') });
    // Paid again, it's square: the second draft still carries it.
    const again = await pay();
    await expect(make('C-5')).rejects.toMatchObject({ code: 'nothing_to_bill', message: expect.stringContaining('Nothing is due') });
    // Posted and then cancelled, the bill holds nothing.
    await postWhole(second, 'C-3');
    await run((ctx) => cancelBillNow(ctx, { id: second, businessDate: DATE, reason: 'Entered twice' }));
    const third = (await make('C-6')).id;
    // The invoice cancelled after billing: the draft's 5.00 comes off.
    await run((ctx) => reverseAllocation(ctx, { id: again, businessDate: DATE, reason: 'Test' }));
    await run((ctx) => cancelInvoiceNow(ctx, { id: s.invoice.id, businessDate: DATE, reason: 'Test' }));
    await expect(make('C-7')).rejects.toMatchObject({ code: 'nothing_to_bill', message: expect.stringContaining('-₹5.00') });
    await run((ctx) => dropBill(ctx, { id: third }));
    await expect(make('C-8')).rejects.toMatchObject({ message: expect.stringContaining('Nothing is due') });

    /** The draft finished as a person would, with the charge's category and the agent's bill attached, and posted. */
    async function postWhole(billId: string, number: string) {
      const { rows: [account] } = await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
        insert into radcore.accounts (name, type) select $1, 'expense' from p returning id`, [`Commission ${tag()}`]);
      const fileId = randomUUID();
      await su.query(`with p as (select set_config('app.principal', 'system:test', true))
        insert into radcore.files (id, kind, store_key, filename, content_type, size, status)
        select $1::uuid, 'purchase_bill', $2, 'bill.pdf', 'application/pdf', 2048, 'ready' from p`, [fileId, `purchase_bill/${fileId}`]);
      await run(async (ctx) => {
        const { id: expenseCategoryId } = await addExpenseCategory(ctx, { name: `Commission ${tag()}`, credit: 'allowed', blockedClause: null,
          accountIds: [account!.id] });
        await changeBill(ctx, { id: billId, supplierId: s.agentId, businessDate: DATE, supplierInvoiceNumber: number, supplierInvoiceDate: DATE,
          supplierGstin: null, statedTotal: m('0'), fileId, notes: null, lines: [{ kind: 'charge', charge: 'other', description: 'Commission',
            hsn: '9961', amount: m('5'), expenseCategoryId, expenseAccountId: account!.id, tdsSectionId: null }] });
      });
      // With its file and category but no total typed, it is refused (RAD-278); with the total, it posts.
      await expect(run((ctx) => postBillNow(ctx, { id: billId }))).rejects.toMatchObject({ code: 'stated_total_needed' });
      await su.query(`with p as (select set_config('app.principal', 'system:test', true))
        update radcore.purchase_bills set stated_total = 5 from p where id = $1`, [billId]);
      await run(async (ctx) => {
        await postBillNow(ctx, { id: billId });
      });
    }
  });
});
