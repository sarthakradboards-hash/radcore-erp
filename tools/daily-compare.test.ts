// RAD-167 (M5-18; ADR-009 §14; GL-118, GL-123 to GL-138) on PostgreSQL 16: a day's made-up Vyapar exports against what
// RadCore holds (the repo is public: no real export is ever a fixture). In a database of its own, since the day's
// balances are the whole company's.
import { randomUUID } from 'node:crypto';
import { addExpense, addExpenseCategory, addParty, compareDayNow, dayByDate, daysPage, figuresPage, markDayRefused, readDayFiles, reconcileDay, reconcileDayContract, recordPayment,
  postExpenseNow } from '@radcore/lib-accounts';
import { createExpense } from '@radcore/lib-accounts/contract';
import { moneyString, quantityString, unitPriceString } from '@radcore/lib-common';
import { decideApproval, defineJob, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addOrder, addReceipt, addReturn, addBill, getOrderById, getReceiptById, getReturnById, placeOrder, postBillNow, postReceipt,
  postReturn } from '@radcore/lib-purchasing';
import { addCreditNote, addInvoice, askCreditNoteApproval, cancelInvoiceNow, creditNoteApprovalSpec, getCreditNoteById, getInvoiceById, postInvoiceNow } from '@radcore/lib-sales';
import { addItem, addPlace, addCategory } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postedDelivery } from './delivered-fixture.ts';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const KEYS = ['migration:write', 'reports:read', 'payments:read', 'payments:write', 'sales:read', 'sales:write', 'deliveries:write', 'invoices:write',
  'parties:write', 'parties:manage', 'items:write', 'locations:write', 'gst:write', 'cost:read', 'credit_notes:write', 'expenses:write',
  'accounts:write', 'purchasing:read', 'purchasing:write', 'inward:write', 'inward:qc', 'bills:write', 'supplier_returns:write', 'invoices:cancel'];
const ROLE = 'compare_test';
const q = (s: string) => quantityString().parse(s);
const price = (s: string) => unitPriceString().parse(s);

type Files = Record<'sales' | 'purchases' | 'daybook' | 'parties' | 'balances' | 'stock', string>;

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the daily compare tests must run, not skip');
});

describe.skipIf(!adminUrl)('the parallel month’s daily compare', { timeout: 120_000 }, () => {
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void>; userId?: string; files?: Files } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('made in beforeAll');
    return x;
  };
  const me = (): Principal & { kind: 'user' } => ({ kind: 'user', userId: made(own.userId), permissions: KEYS, role: ROLE });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(made(own.db), WRITE, me(), randomUUID(), fn);

  const stored = new Map<string, string>();
  const store: FileStore = {
    readFile: async (key) => new TextEncoder().encode(stored.get(key) ?? ''),
    putFile: async () => { throw new Error('not used here'); },
    downloadUrl: async () => '', viewUrl: async () => '', releaseStaged: async () => undefined, deleteStaged: async () => undefined,
    verifyUpload: async () => ({ size: 0, contentType: '' }), presignUpload: async () => ({ key: '', url: '', fields: {} }),
  };
  const upload = async (text: string) => {
    const id = randomUUID();
    const key = `import/${id}`;
    stored.set(key, text);
    await made(own.su).query(`with p as (select set_config('app.principal', 'system:test', true)) insert into radcore.files (id, kind, store_key,
      filename, content_type, size, status) select $1, 'import', $2, 'day.csv', 'text/csv', $3, 'ready' from p`, [id, key, text.length]);
    return id;
  };
  /** Uploads the day's six files, compares, runs the job, and reads the day back. */
  const compare = async (files: Files) => {
    const ids = { sales: await upload(files.sales), purchases: await upload(files.purchases), daybook: await upload(files.daybook),
      parties: await upload(files.parties), balances: await upload(files.balances), stock: await upload(files.stock) };
    const sent: unknown[] = [];
    await run((ctx) => compareDayNow({ ...ctx, jobs: { send: async (_j: unknown, input: unknown) => { sent.push(input); } } }, { date: DATE, files: ids }));
    await defineJob(reconcileDayContract, reconcileDay, { before: readDayFiles, failed: markDayRefused }).handle({ input: sent[0], by: `user:${me().userId}` }, randomUUID(), {
      open: (principal, jobId, w, tx) => runInTransaction(made(own.db), tx ?? WRITE, principal, jobId, w, store),
      load: async () => me(), alert: async () => undefined, files: store,
    });
    return run(async (ctx) => ({ ...await dayByDate(ctx, { date: DATE }),
      figures: (await figuresPage(ctx, { date: DATE, filter: {}, limit: 100 })).items }));
  };

  // A day of every kind: a sale and a value credit note on it, a rounded invoice cancelled the next day, a customer's
  // advance, a purchase bill with its billed reject returned, an expense paid from the bank to a supplier, an expense
  // on credit, a receipt and a payment in cash, and the exports Vyapar would give of the same day.
  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    const su = own.su;
    const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => made((await su.query<T>(sql, params)).rows[0]);
    const insert = async (table: string, columns: string, values: string, params: unknown[] = []) => (await one<{ id: string }>(
      `with p as (select set_config('app.principal', 'system:test', true)) insert into radcore.${table} (${columns}) select ${values} from p returning *`,
      params)).id;
    await su.query(`with p as (select set_config('app.principal', 'system:test', true)) insert into radcore.roles (key, name, description,
      second_factor_required) select $1, $1, 'Test', false from p`, [ROLE]);
    await su.query(`with p as (select set_config('app.principal', 'system:test', true)) insert into radcore.purchase_order_limits (role, max_total)
      select $1, '100000000' from p`, [ROLE]);
    const person = (email: string) => insert('users', 'email, display_name, role', "$1, 'Accounts', 'accounts'", [email]);
    own.userId = await person('compare@example.com');
    const approver = await person('approver@example.com');
    await insert('company', 'legal_name, gstin, address_line1, city, pincode', "'Made-up Scooters', '27AAPFU0939F1ZV', '1 MG Road', 'Pune', '411001'");
    const at = await postedDelivery(run, su, DATE);
    const { id } = await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, shipTo: null,
      lines: [{ deliveryLineId: at.deliveryLineId, qty: '1' as never }] }));
    await run((ctx) => postInvoiceNow(ctx, { id }));

    const note = await run(async (ctx) => {
      const lineId = (await getInvoiceById(ctx, { id })).lines[0]?.id ?? '';
      const { id: noteId } = await addCreditNote(ctx, { invoiceId: id, kind: 'value', businessDate: DATE, locationId: null,
        reason: 'Discount agreed', refund: null, lines: [{ invoiceLineId: lineId, taxable: moneyString().parse('1000.00') }] });
      return { id: noteId, asked: await askCreditNoteApproval(ctx, { id: noteId }) };
    });
    await runInTransaction(made(own.db), WRITE, { kind: 'user', userId: approver, permissions: ['credit_notes:approve'], role: 'accounts' },
      randomUUID(), (ctx) => decideApproval(ctx, creditNoteApprovalSpec, note.asked.id, { decision: 'approve', versionHash: note.asked.versionHash }));

    // An invoice that rounds (84,000.32 to 84,000), cancelled the next day: the day counts it cancelled, with no
    // round-off of it, but its customer still owes it that day.
    const later = await postedDelivery(run, su, DATE, undefined, { rate: '80000.30' });
    const { id: dropped } = await run((ctx) => addInvoice(ctx, { partyId: later.partyId, businessDate: DATE, notes: null, shipTo: null,
      lines: [{ deliveryLineId: later.deliveryLineId, qty: '1' as never }] }));
    await run((ctx) => postInvoiceNow(ctx, { id: dropped }));
    await run((ctx) => cancelInvoiceNow(ctx, { id: dropped, businessDate: '2026-11-16', reason: 'Made-up mistake' }));
    const cancelled = await one<{ name: string; total: string; round_off: string }>(`select p.name, i.total::text, i.round_off::text
      from radcore.invoices i join radcore.parties p on p.id = i.party_id where i.id = $1`, [dropped]);
    expect(cancelled.round_off).not.toBe('0.00');

    const supplier = (name: string) => run((ctx) => addParty(ctx, { name, kinds: ['supplier'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).then((p) => p.id);
    const goods = await supplier('Made-up Frames');
    const spender = await supplier('Made-up Couriers');
    const file = (kind: string) => {
      const fileId = randomUUID();
      return insert('files', 'id, kind, store_key, filename, content_type, size, status', `$1, '${kind}', $2, 'x.pdf', 'application/pdf', 1, 'ready'`,
        [fileId, `${kind}/${fileId}`]);
    };

    // A bill of 3 at 62,000.00 (2 accepted, 1 rejected), and the reject returned after, so it's a debit note.
    const stores = await run(async (ctx) => {
      const { id: categoryId } = await addCategory(ctx, { name: 'Made-up goods' });
      const { id: itemId } = await addItem(ctx, { sku: 'F-1', name: 'Scooter', categoryId, hsn: (await one<{ hsn: string }>(
        'select hsn from radcore.items where id = $1', [at.itemId])).hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false,
        purchasePrice: price('62000') });
      const place = async (kind: 'stores' | 'rejected') => (await addPlace(ctx, { code: kind.toUpperCase(), name: `Made-up ${kind}`, kind })).id;
      return { itemId, stores: await place('stores'), rejects: await place('rejected') };
    });
    const bought = await run(async (ctx) => {
      const { id: orderId } = await addOrder(ctx, { supplierId: goods, businessDate: DATE, expectedBy: null, notes: null,
        lines: [{ itemId: stores.itemId, qty: q('3'), rate: price('62000') }] });
      await placeOrder(ctx, { id: orderId });
      const poLineId = (await getOrderById(ctx, { id: orderId })).lines[0]?.id ?? '';
      const { id: receiptId } = await addReceipt(ctx, { orderId, businessDate: DATE, locationId: stores.stores, rejectsLocationId: stores.rejects,
        supplierRef: null, notes: null, lines: [{ orderLineId: poLineId, received: q('3') }] });
      const receiptLineId = (await getReceiptById(ctx, { id: receiptId })).lines[0]?.id ?? '';
      await postReceipt(ctx, { id: receiptId, lines: [{ lineId: receiptLineId, batches: [{ batchNo: null, accepted: q('2'), rejected: q('1') }],
        serials: [], rejectReason: 'Dented panel' }] });
      return { poLineId, receiptLineId };
    });
    const billFile = await file('purchase_bill');
    await run(async (ctx) => {
      const { id: billId } = await addBill(ctx, { supplierId: goods, businessDate: DATE, supplierInvoiceNumber: 'BILL-1', supplierInvoiceDate: DATE,
        supplierGstin: null, statedTotal: moneyString().parse('195300'), fileId: billFile, notes: null,
        lines: [{ kind: 'goods', poLineId: bought.poLineId, receiptLineId: bought.receiptLineId, qty: q('3'), rate: price('62000') }] });
      await postBillNow(ctx, { id: billId });
    });
    const batchId = (await one<{ id: string }>('select id from radcore.batches where item_id = $1', [stores.itemId])).id;
    const returnNumber = await run(async (ctx) => {
      const { id: returnId } = await addReturn(ctx, { supplierId: goods, businessDate: DATE, locationId: stores.rejects, reason: 'Dented',
        notes: null, lines: [{ receiptLineId: bought.receiptLineId, qty: q('1'), batches: [{ batchId, qty: q('1') }], serials: [] }] });
      await postReturn(ctx, { id: returnId });
      return (await getReturnById(ctx, { id: returnId })).number;
    });

    const bank = await one<{ id: string; name: string }>("select id, name from radcore.accounts where system_key = 'bank'");
    const cash = await one<{ id: string; name: string }>("select id, name from radcore.accounts where system_key = 'cash'");
    const spendAccount = await insert('accounts', 'name, type', "'Made-up courier', 'expense'");
    const expenseFile = await file('expense_bill');
    await run(async (ctx) => {
      const { id: categoryId } = await addExpenseCategory(ctx, { name: 'Made-up courier', credit: 'allowed', blockedClause: null,
        accountIds: [spendAccount] });
      const { id: expenseId } = await addExpense(ctx, createExpense.input.parse({ businessDate: DATE, supplierId: spender,
        supplierInvoiceNumber: 'EXP-1', supplierInvoiceDate: DATE, supplierGstin: null, payFromAccountId: bank.id, statedTotal: '1180',
        fileId: expenseFile, notes: null, lines: [{ categoryId, accountId: spendAccount, description: null, taxable: '1000', gstRate: '18',
          cgst: '90', sgst: '90', igst: '0' }] }));
      await postExpenseNow(ctx, { id: expenseId });
      const { id: owedId } = await addExpense(ctx, createExpense.input.parse({ businessDate: DATE, supplierId: spender,
        supplierInvoiceNumber: 'EXP-CR', supplierInvoiceDate: DATE, supplierGstin: null, payFromAccountId: null, statedTotal: '590',
        fileId: await file('expense_bill'), notes: null, lines: [{ categoryId, accountId: spendAccount, description: null, taxable: '500',
          gstRate: '18', cgst: '45', sgst: '45', igst: '0' }] }));
      await postExpenseNow(ctx, { id: owedId });
    });
    const paid = (kind: 'receipt' | 'payment', partyId: string, amount: string) => run((ctx) => recordPayment(ctx, { kind, partyId,
      businessDate: DATE, amount: moneyString().parse(amount), tds: moneyString().parse('0.00'), accountId: cash.id } as never));
    await paid('receipt', at.partyId, '1000.00');
    await paid('payment', goods, '100.00');
    const ahead = await run((ctx) => addParty(ctx, { name: 'Made-up Advance', kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null }));
    await paid('receipt', ahead.id, '500.00');

    const i = await one<{ number: string; party: string; taxable: string; cgst: string; sgst: string; igst: string; round_off: string; due: string }>(
      `select i.number, p.name party, i.taxable::text, i.cgst::text, i.sgst::text, i.igst::text, i.round_off::text,
       (i.total - 1000 - 1050)::text due from radcore.invoices i join radcore.parties p on p.id = i.party_id where i.id = $1`, [id]);
    const creditNumber = (await run((ctx) => getCreditNoteById(ctx, { id: note.id }))).number;
    const stock = await one<{ value: string }>(`select coalesce(sum(debit - credit), 0)::text as value from radcore.journal_lines
      where account_control_kind = 'stock'`);
    own.files = {
      sales: `Type,Date,Number,Party,Taxable,CGST,SGST,IGST,Cess,Round Off,Total\nSale,15-11-2026,${i.number},${i.party},${i.taxable},${i.cgst},${i.sgst},${i.igst},0,${i.round_off},0`
        + `\nSale Return,15-11-2026,${creditNumber},${i.party},1000,25,25,0,0,0,0\nCancelled,15-11-2026,,,0,0,0,0,0,0,0`,
      purchases: 'Type,Date,Number,Party,Taxable,CGST,SGST,IGST,Cess\nPurchase,15-11-2026,BILL-1,Made-up Frames,186000,4650,4650,0,0'
        + `\nPurchase Return,15-11-2026,${returnNumber},Made-up Frames,62000,1550,1550,0,0\nExpense,15-11-2026,EXP-1,Made-up Couriers,1000,90,90,0,0`
        + '\nExpense,15-11-2026,EXP-CR,Made-up Couriers,500,45,45,0,0',
      daybook: `Type,Date,Number,Party,Account,Amount\nPayment In,15-11-2026,,${i.party},${cash.name},1000\nPayment Out,15-11-2026,,Made-up Frames,${cash.name},100`
        + `\nPayment In,15-11-2026,,Made-up Advance,${cash.name},500`,
      parties: `Party,Receivable,Payable\n${i.party},${i.due},0\nMade-up Frames,0,130100\n${cancelled.name},${cancelled.total},0\nMade-up Advance,-500,0\nMade-up Couriers,0,590`,
      balances: `Account,Balance\n${cash.name},1400\n${bank.name},-1180`,
      stock: `Item,Quantity,Value\nScooter,4,${stock.value}`,
    };
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  it('shows no difference when both hold the same day', async () => {
    const day = await compare(made(own.files));
    expect(day.problems).toEqual([]);
    expect(day.status).toBe('compared');
    expect([...day.figures, ...(day.stockValue === null ? [] : [day.stockValue])].filter((f) => f.needsReason || f.difference !== '0')).toEqual([]);
    expect(day.figures.find((f) => f.figure === 'sales.count')).toMatchObject({ vyapar: '1', radcore: '1' });
  });

  it('shows ₹100 more on one Vyapar invoice on its figure and its document, and a stock value gap as stock valuation', async () => {
    const files = made(own.files);
    const sales = files.sales.replace(/,(\d+)\.00,/, (_m, n: string) => `,${Number(n) + 100}.00,`);
    const day = await compare({ ...files, sales, stock: files.stock.replace(/,[\d.]+$/, ',1') });
    expect(day.figures.filter((f) => f.figure === 'sales.taxable')).toMatchObject([{ difference: '100', needsReason: true, reason: null }]);
    expect(day.figures.filter((f) => f.figure.startsWith('document.'))).toMatchObject([{ figure: 'document.sales', issue: 'amount', difference: '100' }]);
    expect(day.stockValue).toMatchObject({ reason: 'stock valuation', needsReason: true });
    const list = await run((ctx) => daysPage(ctx, { filter: {}, limit: 50 }));
    expect(list.items).toMatchObject([{ date: DATE, status: 'compared', differences: day.figures.filter((f) => f.needsReason).length + 1 }]);
    expect(day.differences).toBe(day.figures.filter((f) => f.needsReason).length + 1);
    const open = await run((ctx) => figuresPage(ctx, { date: DATE, filter: { unexplained: true }, limit: 1 }));
    expect([open.items.length, open.items[0]?.reason, open.next === null]).toEqual([1, null, false]);
    // Without cost:read the stock value, a cost, is masked, and no other row is.
    const blind = await runInTransaction(made(own.db), WRITE, { ...me(), permissions: ['reports:read'] }, randomUUID(),
      (ctx) => dayByDate(ctx, { date: DATE }));
    expect(blind.stockValue).toMatchObject({ vyapar: { masked: '••••••' }, radcore: { masked: '••••••' }, difference: { masked: '••••••' } });
  });

  it('matches an advance written as Payable, and shows a wrong one on the party and the total', async () => {
    const files = made(own.files);
    const day = await compare({ ...files, parties: files.parties.replace('Made-up Advance,-500,0', 'Made-up Advance,0,500') });
    expect(day.figures.filter((f) => f.needsReason)).toEqual([]);
    const wrong = await compare({ ...files, parties: files.parties.replace('Made-up Advance,-500,0', 'Made-up Advance,0,400') });
    expect(wrong.figures.filter((f) => f.needsReason).map((f) => [f.figure, f.name, f.difference]))
      .toEqual([['payable', '', '-100'], ['payable', 'Made-up Advance', '-100']]);
  });

  const named = (day: Awaited<ReturnType<typeof compare>>) => day.figures.filter((f) => f.needsReason && f.name !== '')
    .map((f) => [f.figure, f.name.split(' · ')[1] ?? f.name, f.issue, f.difference]).sort();

  it('shows a difference in purchases, an expense Vyapar alone has, a return RadCore alone has, and a sale return under another party', async () => {
    const files = made(own.files);
    const day = await compare({ ...files,
      sales: files.sales.replace(/(Sale Return,[^,]*,[^,]*,)[^,]*/, '$1Somebody Else'),
      purchases: files.purchases.replace('186000,4650', '186100,4650').replace(/\nPurchase Return[^\n]*/, '')
        + '\nExpense,15-11-2026,EXP-2,Made-up Couriers,500,0,0,0,0' });
    expect(named(day)).toEqual([
      ['document.expenses', 'Made-up Couriers', 'only_vyapar', '500'],
      ['document.purchase_returns', 'Made-up Frames', 'only_radcore', '-65100'],
      ['document.purchases', 'Made-up Frames', 'amount', '100'],
      ['document.sales_returns', 'Somebody Else', 'party', '0'],
    ]);
    const totals = Object.fromEntries(day.figures.filter((f) => f.name === '' && f.needsReason).map((f) => [f.figure, f.difference]));
    expect(totals).toMatchObject({ 'purchases.taxable': '100', 'expenses.taxable': '500', 'purchase_returns.taxable': '-62000',
      'purchase_returns.cgst': '-1550' });
    // A cost's values and detail are masked without cost:read; the sale return is no cost.
    const blind = await runInTransaction(made(own.db), WRITE, { ...me(), permissions: ['reports:read'] }, randomUUID(),
      (ctx) => figuresPage(ctx, { date: DATE, filter: {}, limit: 100 }));
    for (const f of blind.items.filter((x) => /^(document\.)?purchase/.test(x.figure))) expect([f.difference, f.detail]).toEqual([{ masked: '••••••' }, null]);
    expect(blind.items.map((f) => f.figure)).toEqual(expect.arrayContaining(['purchases.taxable', 'document.purchases']));
    expect(blind.items.find((f) => f.figure === 'sales.taxable')?.difference).toBe('0');
    expect(blind.items.find((f) => f.figure === 'document.sales_returns')).toMatchObject({ difference: '0', detail: expect.stringContaining('Somebody Else') as unknown });
  });

  it('shows each party whose balance differs, and no other', async () => {
    const files = made(own.files);
    const day = await compare({ ...files, parties: files.parties.replace(/,[^,]+,0\n/, ',1,0\n').replace(',130100', ',130000').replace('Couriers,0,590', 'Couriers,0,630') });
    expect(named(day).map(([figure, name, , difference]) => [figure, name, figure === 'payable' ? difference : null])).toEqual([
      ['payable', 'Made-up Couriers', '40'], ['payable', 'Made-up Frames', '-100'], ['receivable', expect.stringMatching(/^Party /) as unknown, null],
    ]);
  });

  it('refuses a figure finer than it can keep, rather than rounding it', async () => {
    const files = made(own.files);
    const day = await compare({ ...files, stock: files.stock.replace('Scooter,4,', 'Scooter,4.0001,') });
    expect(day).toMatchObject({ status: 'refused', problems: [{ file: 'stock', row: 2, column: 'Quantity' }] });
  });

  it('refuses the day, listing the row, when an export holds another day’s', async () => {
    const files = made(own.files);
    const day = await compare({ ...files, daybook: files.daybook.replace('15-11-2026', '14-11-2026') });
    expect(day).toMatchObject({ status: 'refused', figures: [], problems: [{ file: 'daybook', row: 2, column: 'Date' }] });
  });
});
