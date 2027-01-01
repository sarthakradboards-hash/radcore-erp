// RAD-140 PR 2 (M4-05; ADR-008 §7, §8, §12, §15; ADR-006 §6, F4's billed variant; the architect on RAD-140) on a real
// PostgreSQL, as the runtime login: a supplier return's billed part, its debit note. Each test makes its own registered
// supplier (so its input GST is claimed), item at 5%, places, PO and posted receipt with a reject, posts its bills, then
// returns. The unbilled part goes back against Goods Received Not Billed first, the billed part against its bills latest
// first at their rates; the debit note is applied to them, and undoing the return opens them again.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, allocatePayment, applyCredit, journalEntryById, journalPage, openFinancialYear, paidOf, recordPayment,
  reverseCreditApplication, toPayParty } from '@radcore/lib-accounts';
import { gstinCheckChar, moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate, unpaidCreditOf } from '@radcore/lib-gst';
import { AppError, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addBill, addOrder, addReceipt, addReturn, cancelBillNow, cancelReturnNow, getOrderById, getReceiptById, getReturnById, placeOrder, postBillNow,
  postReceipt, postReturn,
} from '@radcore/lib-purchasing';
import { getSupplierReturn } from '@radcore/lib-purchasing/contract';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { checker } from './second-person.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const KEYS = ['purchasing:read', 'purchasing:write', 'inward:write', 'inward:qc', 'bills:write', 'supplier_returns:write', 'parties:write',
  'parties:manage', 'items:write', 'locations:write', 'cost:read', 'gst:write', 'journal:read', 'stock:read', 'payments:read', 'payments:write'];
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const letters = (n: number) => [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
const gstin = () => {
  const first14 = `27${letters(3)}C${letters(1)}${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}${letters(1)}1Z`;
  return `${first14}${gstinCheckChar(first14)}`;
};
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the debit note tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('debit notes', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 2 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const asSu = async (fn: (c: pg.PoolClient) => Promise<void>) => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await fn(c);
      await c.query('commit');
    } finally {
      c.release();
    }
  };
  const person = async (): Promise<Principal> => {
    const key = `t_${letters(10).toLowerCase()}`;
    let userId = '';
    await asSu(async (c) => {
      await c.query("insert into radcore.roles (key, name, description, second_factor_required) values ($1, $1, 'Test', false)", [key]);
      await c.query("insert into radcore.purchase_order_limits (role, max_total) values ($1, '100000000')", [key]);
      userId = (await c.query<{ id: string }>(`insert into radcore.users (email, display_name, role) values ($1, 'Test person', $2) returning id`,
        [`debits-${randomUUID()}@example.test`, key])).rows[0]?.id ?? '';
    });
    return { kind: 'user', userId, permissions: KEYS, role: key };
  };
  const file = async () => {
    const id = randomUUID();
    await asSu(async (c) => {
      await c.query(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status)
        values ($1, 'purchase_bill', $2, 'bill.pdf', 'application/pdf', 2048, 'ready')`, [id, `purchase_bill/${id}`]);
    });
    return id;
  };

  /** F2's start: a PO for `accepted + rejected` SCOOTERs at 62,000.00, received with the rejects in Rejected. */
  async function setup(accepted: string, rejected: string, o: { registered?: boolean; rate?: string } = {}) {
    const rate = o.rate ?? '62000';
    const staff = await person();
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const supplierGstin = o.registered === false ? null : gstin();
      const { id: supplierId } = await addParty(ctx, { name: `Supplier ${tag()}`, kinds: ['supplier'], gstin: supplierGstin, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8711${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01', rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `D-${tag()}`, name: 'Scooter', categoryId, hsn, unit: 'NOS', barcode: null, serialised: false,
        hasChassis: false, purchasePrice: unitPriceString().parse(rate) });
      const stores = (await addPlace(ctx, { code: `S${tag()}`, name: `Stores ${tag()}`, kind: 'stores' })).id;
      const rejects = (await addPlace(ctx, { code: `R${tag()}`, name: `Rejected ${tag()}`, kind: 'rejected' })).id;
      return { supplierId, supplierGstin, itemId, stores, rejects };
    }, staff);
    const bought = await run(async (ctx) => {
      const total = String(Number(accepted) + Number(rejected));
      const { id: orderId } = await addOrder(ctx, { supplierId: made.supplierId, businessDate: DATE, expectedBy: null, notes: null,
        lines: [{ itemId: made.itemId, qty: q(total), rate: unitPriceString().parse(rate) }] });
      await placeOrder(ctx, { id: orderId });
      const poLineId = (await getOrderById(ctx, { id: orderId })).lines[0]?.id ?? '';
      const { id: receiptId } = await addReceipt(ctx, { orderId, businessDate: DATE, locationId: made.stores, rejectsLocationId: made.rejects,
        supplierRef: null, notes: null, lines: [{ orderLineId: poLineId, received: q(total) }] });
      const receiptLineId = (await getReceiptById(ctx, { id: receiptId })).lines[0]?.id ?? '';
      await postReceipt(checker(ctx), { id: receiptId, lines: [{ lineId: receiptLineId, batches: [{ batchNo: 'L1', accepted: q(accepted), rejected: q(rejected) }],
        serials: [], rejectReason: 'Dented panel' }] });
      return { poLineId, receiptId, receiptLineId };
    }, staff);
    const batchId = (await pool.query<{ id: string }>('select id from radcore.batches where item_id = $1', [made.itemId])).rows[0]?.id ?? '';
    return { ...made, ...bought, staff, batchId };
  }
  type At = Awaited<ReturnType<typeof setup>>;
  /** A posted bill of `qty` of the receipt line at `rate` plus 5%, stated to the rupee; without it from an unregistered supplier. */
  const bill = async (at: At, qty: string, rate: string) => {
    const taxable = Number(qty) * Number(rate);
    const fileId = await file();
    const { id } = await run((ctx) => addBill(ctx, { supplierId: at.supplierId, businessDate: DATE, supplierInvoiceNumber: `INV/${tag()}`,
      supplierInvoiceDate: DATE, supplierGstin: at.supplierGstin, statedTotal: moneyString().parse(String(Math.round(taxable * (at.supplierGstin === null ? 1 : 1.05)))), fileId,
      notes: null, lines: [{ kind: 'goods', poLineId: at.poLineId, receiptLineId: at.receiptLineId, qty: q(qty), rate: unitPriceString().parse(rate) }] }),
    at.staff);
    expect((await run((ctx) => postBillNow(ctx, { id }), at.staff)).status).toBe('posted');
    return id;
  };
  const giveBack = async (at: At, qty: string) => {
    const { id } = await run((ctx) => addReturn(ctx, { supplierId: at.supplierId, businessDate: DATE, locationId: at.rejects, reason: 'Dented in transit',
      notes: null, lines: [{ receiptLineId: at.receiptLineId, qty: q(qty), batches: [{ batchId: at.batchId, qty: q(qty) }], serials: [] }] }), at.staff);
    return { id, posted: await run((ctx) => postReturn(ctx, { id }), at.staff) };
  };
  const entryOf = (at: At, id: string) => run(async (ctx) => {
    const page = await journalPage(ctx, { limit: 100, filter: { from: DATE, to: DATE, kind: 'supplier_return' } });
    const entry = page.items.find((e) => e.source.id === id && e.reversesEntryId === null)?.id ?? '';
    return (await journalEntryById(ctx, { id: entry })).lines.map((l) => `${l.account.name} ${l.debit} ${l.credit}`).sort();
  }, at.staff);
  const paid = (at: At, billId: string) => run(async (ctx) => (await paidOf(ctx, 'purchase_bills', [billId])).get(billId)?.paid ?? '0.00', at.staff);
  const onHand = async (itemId: string, locationId: string) => (await pool.query<{ qty: string; value: string }>(`select
    coalesce(sum(case direction when 'in' then qty when 'out' then -qty else 0 end), 0)::numeric(18, 0)::text as qty,
    coalesce(sum(case direction when 'out' then -value else value end), 0)::numeric(18, 2)::text as value
    from radcore.stock_movements where item_id = $1 and location_id = $2`, [itemId, locationId])).rows[0];

  // RAD-232: a debit note is the bill's price, so a return of billed goods is refused at the draft for someone without cost:read;
  // unbilled goods go back by quantity alone.
  it('refuses a draft return of billed goods without cost:read, and lets unbilled goods go back', async () => {
    const billed = await setup('2', '1');
    await bill(billed, '3', '62000');
    const unbilled = await setup('2', '1');
    const blind = (at: At): Principal => ({ ...at.staff, permissions: KEYS.filter((k) => k !== 'cost:read') });
    const draft = (at: At) => run((ctx) => addReturn(ctx, { supplierId: at.supplierId, businessDate: DATE, locationId: at.rejects, reason: 'Dented',
      notes: null, lines: [{ receiptLineId: at.receiptLineId, qty: q('1'), batches: [{ batchId: at.batchId, qty: q('1') }], serials: [] }] }), blind(at));
    expect(await draft(billed).then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)))).toBe('cost_read_needed');
    const { id } = await draft(unbilled);
    expect((await run((ctx) => postReturn(ctx, { id }), blind(unbilled))).debitNoteNumber).toBeNull();
  });

  // F4's billed variant: the reject billed at 62,000.00 plus 5%; its return is a debit note, Dr Creditors 65,100.00, Cr
  // Stock in Hand 62,000.00, Cr Input CGST and SGST 1,550.00 each, applied to the bill.
  it('debits a billed reject against its bill at the bill’s rates (F4’s billed variant), applied to that bill', async () => {
    const at = await setup('2', '1');
    const billId = await bill(at, '3', '62000');
    const { id, posted } = await giveBack(at, '1');
    const r = await run((ctx) => getReturnById(ctx, { id }), at.staff);
    expect(posted.debitNoteNumber).toMatch(/^DBN\/\d{2}-\d{2}\/\d{5}$/);
    expect(await entryOf(at, id)).toEqual(['Creditors 65100.00 0.00', 'Input CGST 0.00 1550.00', 'Input SGST 0.00 1550.00',
      'Stock in Hand 0.00 62000.00'].sort());
    expect([r.lines[0]?.unbilledQty, r.lines[0]?.billed.map((b) => [b.billId, b.qty, b.taxable, b.cgst]), r.debitNote?.total, r.debitTotal])
      .toEqual(['0.000', [[billId, '1.000', '62000.00', '1550.00']], '65100.00', '65100.00']);
    expect([r.applications.map((a) => [a.documentId, a.amount, a.reversed]), await paid(at, billId)]).toEqual([[[billId, '65100.00', false]], '65100.00']);
    expect(getSupplierReturn.output.safeParse(r).error).toBeUndefined();
  });

  // RAD-275: what a return couldn't use on its own bill goes to another; while it's there the return can't be cancelled,
  // since that would reopen a bill the cancel never locked.
  /** A return whose own bill was already paid, so all of its debit note is credit, and another open bill to put it on. */
  const unusedReturn = async () => {
    const at = await setup('2', '1');
    const other = await bill(at, '2', '62000');
    const debited = await bill(at, '1', '63000');
    await run(async (ctx) => {
      const bank = (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
      const { id: paymentId } = await recordPayment(ctx, { kind: 'payment', partyId: at.supplierId, businessDate: DATE,
        amount: moneyString().parse('66150'), accountId: bank });
      await allocatePayment(ctx, { id: paymentId, businessDate: DATE,
        lines: [{ documentTable: 'purchase_bills', documentId: debited, amount: moneyString().parse('66150') }] });
    }, { ...at.staff, role: 'owner' } as Principal); // past the supplier limit (D-050)
    const { id } = await giveBack(at, '1');
    const apply = () => run((ctx) => applyCredit(ctx, { creditTable: 'supplier_returns', creditId: id, documentTable: 'purchase_bills',
      documentId: other, amount: moneyString().parse('100'), businessDate: DATE }), at.staff);
    const cancel = () => run((ctx) => cancelReturnNow(ctx, { id, businessDate: DATE, reason: 'Entered in error' }), at.staff);
    return { at, id, other, apply, cancel };
  };
  it('lets only one of an apply and a cancel of one return through, when both are pressed at once', async () => {
    const { at, other, apply, cancel } = await unusedReturn();
    const [applied, cancelled] = await Promise.all([code(apply()), code(cancel())]);
    expect([applied, cancelled].filter((c) => c === 'ok')).toHaveLength(1);
    expect(await paid(at, other)).toBe(applied === 'ok' ? '100.00' : '0.00');
  });
  it('refuses to cancel a return while its credit is on a bill it didn’t debit, and cancels once that’s undone', async () => {
    const { at, id, other, apply, cancel } = await unusedReturn();
    expect((await run((ctx) => toPayParty(ctx, { id: at.supplierId }), at.staff)).credits)
      .toMatchObject([{ table: 'supplier_returns', id, amount: '66150.00', left: '66150.00' }]);
    // RAD-275 (Rule 37's list): a credit applied to a bill counts as paid, until it's undone.
    const unpaid = async () => (await run((ctx) => unpaidCreditOf(ctx, { asAt: '2027-06-30' }), at.staff))
      .items.filter((i) => i.documentId === other).map((i) => i.unpaid);
    const before = await unpaid();
    const { id: applied } = await apply();
    expect(await code(cancel())).toBe('still_applied');
    // The return names the bill it was applied to, so the person knows where to undo it.
    const named = (await run((ctx) => getReturnById(ctx, { id }), at.staff)).applications.find((a) => a.documentId === other);
    expect([named?.documentTable, named?.documentNumber]).toEqual(['purchase_bills', expect.stringMatching(/./) as unknown]);
    expect([before, await unpaid()]).toEqual([['130200.00'], ['130100.00']]);
    await run((ctx) => reverseCreditApplication(ctx, { id: applied, businessDate: DATE, reason: 'Applied in error' }), at.staff);
    expect([await unpaid(), await code(cancel()), await paid(at, other)]).toEqual([before, 'ok', '0.00']);
  });

  // §8: unbilled first. 2 accepted and 2 rejected; the bill takes the 2 accepted and 1 reject. Two rejects back: 1 still
  // unbilled goes back against Goods Received Not Billed, the other is debited.
  it('splits a return unbilled first, then billed', async () => {
    const at = await setup('2', '2');
    await bill(at, '3', '62000');
    const { id } = await giveBack(at, '2');
    const r = await run((ctx) => getReturnById(ctx, { id }), at.staff);
    expect([r.lines[0]?.unbilledQty, r.lines[0]?.unbilledValue, r.lines[0]?.billed.map((b) => b.qty), r.debitNote?.total])
      .toEqual(['1.000', '62000.00', ['1.000'], '65100.00']);
    expect(await entryOf(at, id)).toEqual(['Creditors 65100.00 0.00', 'Goods Received Not Billed 62000.00 0.00', 'Input CGST 0.00 1550.00',
      'Input SGST 0.00 1550.00', 'Stock in Hand 0.00 124000.00'].sort());
  });

  // The architect on RAD-140: a line billed by two bills is debited against the later first. Bill A takes the 2 accepted
  // at 62,000.00, bill B the reject at 63,000.00 (within the 2% tolerance), so the reject's return is B's, at its rate.
  it('debits the later of two bills on one receipt line first, at its rate', async () => {
    const at = await setup('2', '1');
    const first = await bill(at, '2', '62000');
    const later = await bill(at, '1', '63000');
    const { id } = await giveBack(at, '1');
    const r = await run((ctx) => getReturnById(ctx, { id }), at.staff);
    expect(r.lines[0]?.billed.map((b) => [b.billId, String(b.rate).startsWith('63000'), b.taxable])).toEqual([[later, true, '63000.00']]);
    expect([r.debitNote?.total, await paid(at, later), await paid(at, first)]).toEqual(['66150.00', '66150.00', '0.00']);
    // B revalued the reject to what it billed, so it leaves at 63,000.00 and nothing goes to Cost of Goods Sold.
    expect(await entryOf(at, id)).toEqual(['Creditors 66150.00 0.00', 'Input CGST 0.00 1575.00', 'Input SGST 0.00 1575.00',
      'Stock in Hand 0.00 63000.00'].sort());
  });

  // auditor-2 on #396: the reversal follows what the bill claimed, as its entry posted it. A supplier that turns composition
  // after the bill still has the bill's GST reversed; an unregistered supplier's bill has no GST (RAD-267), so its note has
  // none.
  it('reverses input GST as the bill claimed it: after the supplier turns composition, and none for an unregistered one', async () => {
    const at = await setup('2', '1');
    await bill(at, '3', '62000');
    await asSu(async (c) => { await c.query('update radcore.parties set composition = true where id = $1', [at.supplierId]); });
    const { id } = await giveBack(at, '1');
    const plain = await setup('2', '1', { registered: false });
    await bill(plain, '3', '62000');
    const { id: other } = await giveBack(plain, '1');
    expect([await entryOf(at, id), await entryOf(plain, other)]).toEqual([
      ['Creditors 65100.00 0.00', 'Input CGST 0.00 1550.00', 'Input SGST 0.00 1550.00', 'Stock in Hand 0.00 62000.00'].sort(),
      ['Creditors 62000.00 0.00', 'Stock in Hand 0.00 62000.00'].sort()]);
    // RAD-268: the return's 3B row follows its bill line, not the supplier as it is now.
    expect((await su.query(`select sign, credit_cgst, credit_reason from radcore.gst_inward_lines where document_id = $1`, [id])).rows)
      .toEqual([{ sign: -1, credit_cgst: '1550.00', credit_reason: null }]);
  });

  // §8: applied only while the bill has anything open. Paid 150,000.00 of its 195,300.00, the bill takes 45,300.00 of the
  // 65,100.00 note; the rest stays as credit with the supplier.
  it('applies to a part-paid bill only what is open on it', async () => {
    const at = await setup('2', '1');
    const billId = await bill(at, '3', '62000');
    const bank = (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
    await run(async (ctx) => {
      const { id: paymentId } = await recordPayment(ctx, { kind: 'payment', partyId: at.supplierId, businessDate: DATE, amount: moneyString().parse('150000'),
        accountId: bank });
      await allocatePayment(ctx, { id: paymentId, businessDate: DATE, lines: [{ documentTable: 'purchase_bills', documentId: billId,
        amount: moneyString().parse('150000') }] });
    }, { ...at.staff, role: 'owner' } as Principal); // past the supplier limit (D-050)
    const { id } = await giveBack(at, '1');
    const r = await run((ctx) => getReturnById(ctx, { id }), at.staff);
    expect([r.applications.map((a) => a.amount), await paid(at, billId)]).toEqual([['45300.00'], '195300.00']);
  });

  // RAD-158 (the auditor on #448): a bill owes its total less its TDS, so a return applies only what's owed less paid.
  // 195,300.00 with 300.00 of TDS owes 195,000.00; paid 150,000.00, the 65,100.00 note applies 45,000.00.
  it('applies to a part-paid bill with TDS only what it owes less what is paid', async () => {
    const at = await setup('2', '1');
    const billId = await bill(at, '3', '62000');
    await su.query(`with p as (select set_config('app.principal', 'system:test', true), set_config('session_replication_role', 'replica', true))
      update radcore.purchase_bills set tds = '300' from p where id = $1`, [billId]);
    const bank = (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
    await run(async (ctx) => {
      const { id: paymentId } = await recordPayment(ctx, { kind: 'payment', partyId: at.supplierId, businessDate: DATE, amount: moneyString().parse('150000'),
        accountId: bank });
      await allocatePayment(ctx, { id: paymentId, businessDate: DATE, lines: [{ documentTable: 'purchase_bills', documentId: billId,
        amount: moneyString().parse('150000') }] });
    }, { ...at.staff, role: 'owner' } as Principal); // past the supplier limit (D-050)
    const { id } = await giveBack(at, '1');
    const r = await run((ctx) => getReturnById(ctx, { id }), at.staff);
    expect([r.applications.map((a) => a.amount), await paid(at, billId)]).toEqual([['45000.00'], '195000.00']);
  });

  // backend-3 on #398: returns and a bill splitting one receipt line three ways leave Goods Received Not Billed at 0.00. Three
  // rejects at 33.333333 accrued 100.00; a return, a bill and a return clear 33.33, 33.33 and 33.34, returns taking the
  // pool from the top as bills take it from the bottom, so the last share takes what's left (not 33.33 at rate × qty).
  it('clears exactly what the receipt accrued when returns and a bill split a line three ways', async () => {
    const at = await setup('0', '3', { rate: '33.333333' });
    const { id: first } = await giveBack(at, '1');
    const billId = await bill(at, '1', '33.333333');
    const { id: second } = await giveBack(at, '1');
    const left = (await pool.query<{ v: string }>(`select coalesce(sum(l.credit - l.debit), 0)::numeric(18, 2)::text as v
      from radcore.journal_lines l join radcore.accounts a on a.id = l.account_id join radcore.journal_entries e on e.id = l.entry_id
      where a.system_key = 'grni' and e.source_id = any($1::uuid[])`, [[at.receiptId, billId, first, second]])).rows[0]?.v;
    const shares = await Promise.all([first, second].map(async (id) => (await run((ctx) => getReturnById(ctx, { id }), at.staff)).unbilledValue));
    expect([shares, left]).toEqual([['33.33', '33.34'], '0.00']);
  });

  // RC-129 and §7: undoing the return reverses its debit note's application, so the bill is open again; until then the
  // bill can't be cancelled (bill_returned).
  it('cancels a debit note: the bill open again, the reject back; the bill stays until then', async () => {
    const at = await setup('2', '1');
    const billId = await bill(at, '3', '62000');
    const { id } = await giveBack(at, '1');
    const held = await code(run((ctx) => cancelBillNow(ctx, { id: billId, businessDate: DATE, reason: 'Wrong supplier' }), at.staff));
    await run((ctx) => cancelReturnNow(ctx, { id, businessDate: DATE, reason: 'The supplier refused it' }), at.staff);
    const r = await run((ctx) => getReturnById(ctx, { id }), at.staff);
    expect([held, r.status, r.applications.map((a) => a.reversed), await paid(at, billId), await onHand(at.itemId, at.rejects)])
      .toEqual(['bill_returned', 'cancelled', [true], '0.00', { qty: '1', value: '62000.00' }]);
  });
});
