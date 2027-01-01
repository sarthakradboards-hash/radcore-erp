// The test copy's sample data (RAD-175, ADR-004 §7): synthetic only, as the repo is public. One business month,
// October 2026, through the real services as the app login, so every rule, number series and journal entry is the
// app's own: parties and items, opening stock, buying (PO → goods receipt → bill → payment), selling (quote → order →
// delivery → invoice → receipt), expenses, and so one GST month with GSTR-1 and 3B to read. It ends with the books
// check, and refuses to finish unless that finds nothing.
// Written as the owner, like the e2e seed (e2e/people.ts) and the sales tests' fixtures: the sample people (their
// password is REVIEW_SAMPLE_PASSWORD, never in the repo), the price list (priceListFrom), and the sample-data marker
// the api checks on Vercel. Run once per database: with the marker there, it does nothing.
//   SAMPLE_DATABASE_URL (radcore_app), SAMPLE_OWNER_URL (radcore_owner), SAMPLE_PASSWORD: `node tools/sample-data.ts`
import { randomUUID } from 'node:crypto';
import {
  addAccount, addExpense, addExpenseCategory, addParty, allocatePayment, openFinancialYear, postExpenseNow, recordPayment, setCompanyProfile,
  setCreditTerms,
} from '@radcore/lib-accounts';
import { gstinCheckChar, moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { gstr1Of, gstr3bOf, putGstRate } from '@radcore/lib-gst';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addBill, addOrder as addPurchaseOrder, addReceipt, getOrderById as getPurchaseOrder, getReceiptById, placeOrder, postBillNow, postReceipt,
  setOrderLimit,
} from '@radcore/lib-purchasing';
import {
  acceptQuoteNow, addDelivery, addInvoice, addOrder, addQuote, confirmOrderNow, getDeliveryById, getOrderById, postDeliveryNow, postInvoiceNow, sendQuoteNow,
  setPartyList,
} from '@radcore/lib-sales';
import { addProductType, checkBooks, setChecklist, setServiceModel, setServicePart } from '@radcore/lib-service';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { createPasswords } from '../packages/lib-platform/src/auth/passwords.ts';
import { PERMISSIONS } from '../packages/lib-platform/src/permissions.ts';
import { fitsOf, KINGSONG_MODELS, KINGSONG_PARTS, samplePrice } from './kingsong-catalog.ts';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

/** The settings row the api on Vercel looks for before it serves (ADR-004 §7: "the database carries the sample-data marker"). */
export const SAMPLE_MARKER = 'platform.sample_data';
/** Where the sample people sign in: `<role>@…`, an address no one can receive at (.test, RFC 2606). */
export const SAMPLE_DOMAIN = 'sample.radcore.test';
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const q = (s: string) => quantityString().parse(s);
const rate = (s: string) => unitPriceString().parse(s);
const money = (s: string) => moneyString().parse(s);
const pct = (s: string) => percentString({ max: '100' }).parse(s);
/** A made-up GSTIN with a valid check character: state, then a PAN-shaped part that is clearly sample (ZZ…). */
const gstin = (state: string, pan: string) => `${state}${pan}1Z${gstinCheckChar(`${state}${pan}1Z`)}`;

type Seeded = { people: { role: string; email: string }[]; month: string };

export async function seedSampleData(o: { appUrl: string; ownerUrl: string; password: string }): Promise<Seeded | 'already'> {
  const app = new pg.Pool({ connectionString: o.appUrl, max: 1 });
  const owner = new pg.Pool({ connectionString: o.ownerUrl, max: 1 });
  try {
    return await seed(app, owner, o.password);
  } finally {
    await app.end();
    await owner.end();
  }
}

async function seed(app: pg.Pool, owner: pg.Pool, password: string): Promise<Seeded | 'already'> {
  // Every owner write names who made it (the audit trigger refuses one that doesn't).
  const asOwner = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) => {
    const c = await owner.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:sample-data', true)");
      const { rows } = await c.query<T>(text, values);
      await c.query('commit');
      return rows;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  };
  const dev = `dev@${SAMPLE_DOMAIN}`;
  // Every run (each test-copy redeploy) clears the sample people's authenticators, so they enrol afresh at next sign-in;
  // dev@ keeps its own (Sarthak, 4 Dec).
  await asOwner(`with u as (select id from radcore.users where email like $1 and email <> $2),
    f as (delete from radcore.second_factors where user_id in (select id from u)),
    r as (delete from radcore.recovery_codes where user_id in (select id from u))
    delete from radcore.pending_sign_ins where user_id in (select id from u)`, [`%@${SAMPLE_DOMAIN}`, dev]);
  const marked = (await asOwner('select 1 from radcore.settings where key = $1', [SAMPLE_MARKER])).length > 0;
  if (!marked) {
    // Never over a database with business in it: sample data goes only into an empty copy.
    const [{ n } = { n: 0 }] = await asOwner<{ n: number }>('select (select count(*) from radcore.parties where system_key is null) + (select count(*) from radcore.journal_entries) n');
    if (Number(n) > 0) throw new Error('This database already holds parties or journal entries: sample data goes only into an empty test copy');
  }
  const hash = await (await createPasswords()).hash(password);
  // Sarthak's own sign-in (4 Dec): every key, as the admin role, so second factor too. Added once; a copy that has it in
  // another role moves it to admin, its password and authenticator untouched.
  await asOwner(`insert into radcore.users (email, display_name, password_hash, password_set_at, status, role, role_since)
    values ($1, 'Dev', $2, now(), 'active', 'admin', now()) on conflict (email_key) do update
    set role = 'admin', role_since = now() where users.role is distinct from 'admin'`, [dev, hash]);
  if (marked) return 'already';

  // One sample person per built-in role, all with the one password; second-factor roles enrol at their first sign-in.
  // The people are the only rows committed before the first service transaction, whose parties the guard above
  // sees; so a run that failed part-way left at most these, and they're taken over here, password and role set again.
  const roles = await asOwner<{ key: string; name: string }>(
    'select key, name from radcore.roles where key in (select role from radcore.role_templates) order by key');
  const people: Seeded['people'] = [];
  let ownerId = '';
  let adminId = '';
  for (const { key, name } of roles) {
    const email = `${key}@${SAMPLE_DOMAIN}`;
    const [u] = await asOwner<{ id: string }>(`insert into radcore.users (email, display_name, password_hash, password_set_at, status, role)
      values ($1, $2, $3, now(), 'active', $4)
      on conflict (email_key) do update set display_name = excluded.display_name, password_hash = excluded.password_hash,
        password_set_at = now(), status = 'active', role = excluded.role
      returning id`, [email, `Sample ${name}`, hash, key]);
    if (key === 'owner') ownerId = u?.id ?? '';
    if (key === 'admin') adminId = u?.id ?? '';
    people.push({ role: key, email });
  }
  if (ownerId === '') throw new Error('No built-in owner role: run the migrations first');

  // The documents are the sample owner's, holding every key, as one person running a small business would.
  const me: Principal = { kind: 'user', userId: ownerId, permissions: PERMISSIONS.map((p) => p.key), ownScope: [], role: 'owner' };
  const db = createDatabase(app);
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, me, randomUUID(), fn);
  const system = async (key: string) => (await asOwner<{ id: string }>('select id from radcore.accounts where system_key = $1', [key]))[0]?.id ?? '';
  // A bill or expense posts only with the supplier's copy attached. The sample's is a file record with nothing stored
  // behind it, as the bill and expense tests make one: opening it on the test copy says the file isn't there.
  const attachment = async (kind: 'purchase_bill' | 'expense_bill', number: string) => (await asOwner<{ id: string }>(
    `insert into radcore.files (kind, store_key, filename, content_type, size, status) values ($1, $2, $3, 'application/pdf', 2048, 'ready')
     returning id`, [kind, `${kind}/${randomUUID()}`, `${number.replaceAll('/', '-')}.pdf`]))[0]?.id ?? null;
  // The showroom sells from the opening batch; bought goods went to the stores.
  const batchOf = async (itemId: string) => (await asOwner<{ id: string }>(
    "select id from radcore.batches where item_id = $1 and supplier_id is null and batch_no = 'OPEN'", [itemId]))[0]?.id ?? '';

  // The company, the year and the month's rates.
  const made = await run(async (ctx) => {
    await setCompanyProfile(ctx, { legalName: 'Sample Scooters Pvt Ltd', gstin: gstin('27', 'ZZZCS0001A'), addressLine1: 'Plot 1, Sample Industrial Area',
      addressLine2: null, city: 'Pune', pincode: '411001', reason: 'Sample data for the test copy' });
    await openFinancialYear(ctx, '2026-10-01');
    for (const [hsn, r] of [['87116010', '5'], ['85076000', '18'], ['9965', '18'], ['9972', '18']] as const) {
      await putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01', rate: percentString().parse(r), source: 'Sample rate, not advice', note: null,
        reason: 'Sample data' });
    }
    const { id: scooters } = await addCategory(ctx, { name: 'Electric scooters' });
    const { id: spares } = await addCategory(ctx, { name: 'Batteries and spares' });
    const item = async (sku: string, name: string, categoryId: string, hsn: string, cost: string) => (await addItem(ctx, { sku, name, categoryId, hsn,
      unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: rate(cost) })).id;
    const items = {
      city: await item('SMP-CITY', 'Sample City scooter', scooters, '87116010', '58000'),
      pro: await item('SMP-PRO', 'Sample Pro scooter', scooters, '87116010', '82000'),
      battery: await item('SMP-BAT60', 'Sample 60V battery pack', spares, '85076000', '18000'),
    };
    const place = async (code: string, name: string, kind: 'store' | 'stores' | 'rejected') => (await addPlace(ctx, { code, name, kind })).id;
    const places = { showroom: await place('PUNE-SR', 'Pune showroom', 'store'), stores: await place('PUNE-ST', 'Pune stores', 'stores'),
      rejected: await place('PUNE-RJ', 'Pune rejected goods', 'rejected') };
    const party = async (name: string, kinds: ('customer' | 'dealer' | 'supplier')[], state: string, partyGstin: string | null, city: string) =>
      (await addParty(ctx, { name, kinds, gstin: partyGstin, pan: null, composition: false, stateCode: state, phone: null, email: null,
        addressLine1: '1 Sample Street', addressLine2: null, city, pincode: state === '27' ? '411002' : state === '29' ? '560001' : '380001' })).id;
    const parties = {
      fleet: await party('Sample Fleet Rentals LLP', ['customer'], '27', gstin('27', 'ZZZFS0002B'), 'Pune'),
      walkIn: await party('Sample Walk-in Customer', ['customer'], '27', null, 'Pune'),
      dealer: await party('Sample Motors Bengaluru', ['dealer'], '29', gstin('29', 'ZZZPM0003C'), 'Bengaluru'),
      maker: await party('Sample EV Works Pvt Ltd', ['supplier'], '27', gstin('27', 'ZZZPE0004D'), 'Pune'),
      cells: await party('Sample Cells Gujarat Pvt Ltd', ['supplier'], '24', gstin('24', 'ZZZPC0005E'), 'Ahmedabad'),
      landlord: await party('Sample Estates LLP', ['supplier'], '27', gstin('27', 'ZZZFE0006F'), 'Pune'),
    };
    for (const id of [parties.fleet, parties.walkIn, parties.dealer]) {
      await setCreditTerms(ctx, { id, creditDays: 30, creditLimit: money('2000000'), reason: 'Sample data' });
    }
    // The owner places purchase orders up to 50 lakh without approval.
    await setOrderLimit(ctx, { role: 'owner', maxTotal: money('5000000'), reason: 'Sample data' });
    // Opening stock on 1 October, at cost.
    await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: '2026-10-01', ins: [
      { itemId: items.city, locationId: places.showroom, qty: q('6'), rate: rate('58000'), batches: [{ batchNo: 'OPEN', qty: q('6') }] },
      { itemId: items.pro, locationId: places.showroom, qty: q('4'), rate: rate('82000'), batches: [{ batchNo: 'OPEN', qty: q('4') }] },
      { itemId: items.battery, locationId: places.showroom, qty: q('5'), rate: rate('18000'), batches: [{ batchNo: 'OPEN', qty: q('5') }] },
    ] });
    return { items, places, parties };
  });
  const { items, places, parties } = made;

  // The workshop's catalog (RAD-190): the KingSong unicycles as models and their spare parts, with made-up prices.
  const partRates = await run(async (ctx) => {
    const { id: productTypeId } = await addProductType(ctx, { name: 'Unicycle' });
    await setChecklist(ctx, { id: productTypeId, items: ['Tyre and tube', 'Pedals and pads', 'Lights and horn', 'Charging port', 'Battery reading',
      'Test ride'] });
    const item = async (sku: string, name: string, categoryId: string, hsn: string) => (await addItem(ctx, { sku, name, categoryId, hsn,
      unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null })).id;
    const { id: wheels } = await addCategory(ctx, { name: 'Electric unicycles' });
    const { id: spares } = await addCategory(ctx, { name: 'Unicycle spares' });
    const models = new Map<string, string>();
    for (const [n, m] of KINGSONG_MODELS.entries()) {
      const itemId = await item(`KS-EUC-${String(n + 1).padStart(2, '0')}`, `KingSong ${m}`, wheels, '87116010');
      await setServiceModel(ctx, { itemId, productTypeId, warrantyMonths: 12 });
      models.set(m, itemId);
    }
    const rates: Record<string, string> = {};
    for (const [n, name] of KINGSONG_PARTS.entries()) {
      const itemId = await item(`KS-P-${String(n + 1).padStart(3, '0')}`, name, spares, '8714');
      await setServicePart(ctx, { itemId, productTypeId, warrantyMonths: 3, active: true, fits: fitsOf(name).map((m) => models.get(m) ?? '') });
      rates[itemId] = samplePrice(name);
    }
    return rates;
  });

  // Selling prices, in force from 1 October, for every customer (the lists' approval dates them, so the fixture writes them).
  const list = await priceListFrom(owner, '2026-10-01', { [items.city]: '72000', [items.pro]: '99000', [items.battery]: '24000', ...partRates },
    { partyId: parties.fleet });
  // The default list too, so the workshop's parts show their prices.
  await asOwner("insert into radcore.settings (key, value) values ('sales.default_price_list', to_jsonb($1::text))", [list]);
  await run(async (ctx) => {
    for (const partyId of [parties.walkIn, parties.dealer]) await setPartyList(ctx, { partyId, priceListId: list, reason: 'Sample data' });
  });

  // Buying: scooters from Pune (CGST and SGST), batteries from Gujarat (IGST); received, billed, and the first paid.
  const buy = async (supplierId: string, itemId: string, qty: string, cost: string, days: { po: string; grn: string; bill: string }, billNo: string,
    supplierGstin: string, total: string) => {
    const { orderId, receiptId, receiptLineId, poLineId } = await run(async (ctx) => {
      const { id } = await addPurchaseOrder(ctx, { supplierId, businessDate: days.po, expectedBy: null, notes: null,
        lines: [{ itemId, qty: q(qty), rate: rate(cost) }] });
      await placeOrder(ctx, { id });
      const line = (await getPurchaseOrder(ctx, { id })).lines[0]?.id ?? '';
      const { id: grn } = await addReceipt(ctx, { orderId: id, businessDate: days.grn, locationId: places.stores, rejectsLocationId: places.rejected,
        supplierRef: `DC-${billNo}`, notes: null, lines: [{ orderLineId: line, received: q(qty) }] });
      const grnLine = (await getReceiptById(ctx, { id: grn })).lines[0]?.id ?? '';
      // A second person checks the goods (D-029): the sample admin, not the owner who recorded them.
      await postReceipt({ ...ctx, principal: { ...me, userId: adminId } }, { id: grn, lines: [{ lineId: grnLine, batches: [{ batchNo: null, accepted: q(qty), rejected: q('0') }], serials: [],
        rejectReason: null }] });
      return { orderId: id, receiptId: grn, receiptLineId: grnLine, poLineId: line };
    });
    const fileId = await attachment('purchase_bill', billNo);
    const bill = await run(async (ctx) => {
      const { id } = await addBill(ctx, { supplierId, businessDate: days.bill, supplierInvoiceNumber: billNo, supplierInvoiceDate: days.bill,
        supplierGstin, statedTotal: money(total), fileId, notes: null,
        lines: [{ kind: 'goods', poLineId, receiptLineId, qty: q(qty), rate: rate(cost) }] });
      await postBillNow(ctx, { id });
      return id;
    });
    return { orderId, receiptId, bill };
  };
  const scooterBill = await buy(parties.maker, items.city, '10', '58000', { po: '2026-10-02', grn: '2026-10-05', bill: '2026-10-05' }, 'SEW/1041',
    gstin('27', 'ZZZPE0004D'), '609000');
  await buy(parties.cells, items.battery, '8', '18000', { po: '2026-10-03', grn: '2026-10-09', bill: '2026-10-09' }, 'SCG/778',
    gstin('24', 'ZZZPC0005E'), '169920');
  const bank = await system('bank');
  await run(async (ctx) => {
    const { id } = await recordPayment(ctx, { kind: 'payment', partyId: parties.maker, businessDate: '2026-10-20', amount: money('609000'), accountId: bank });
    await allocatePayment(ctx, { id, businessDate: '2026-10-20', lines: [{ documentTable: 'purchase_bills', documentId: scooterBill.bill, amount: money('609000') }] });
  });

  // Selling: a quote the fleet accepts, a dealer's order out of state, and a walk-in sale; each delivered and invoiced.
  const sell = async (partyId: string, lines: { itemId: string; qty: string; price: string }[], days: { order: string; deliver: string },
    quote?: string) => {
    const orderId = await run(async (ctx) => {
      const asked = lines.map((l) => ({ itemId: l.itemId, qty: q(l.qty), rate: rate(l.price), discountPercent: pct('0') }));
      if (quote === undefined) return (await addOrder(ctx, { partyId, businessDate: days.order, notes: null, lines: asked })).id;
      const { id } = await addQuote(ctx, { partyId, businessDate: quote, validUntil: null, notes: 'Fleet of city scooters', lines: asked });
      await sendQuoteNow(ctx, { id });
      return (await acceptQuoteNow(ctx, { id, businessDate: days.order })).orderId;
    });
    const picks: { orderLineId: string; qty: ReturnType<typeof q>; batches: { batchId: string; qty: ReturnType<typeof q> }[]; serials: string[] }[] = [];
    const order = await run((ctx) => confirmOrderNow(ctx, { id: orderId }).then(() => getOrderById(ctx, { id: orderId })));
    for (const l of order.lines) {
      picks.push({ orderLineId: l.id, qty: q(String(l.qty)), batches: [{ batchId: await batchOf(l.itemId), qty: q(String(l.qty)) }], serials: [] });
    }
    return run(async (ctx) => {
      const { id } = await addDelivery(ctx, { orderId, locationId: places.showroom, businessDate: days.deliver, notes: null, lines: picks });
      await postDeliveryNow(ctx, { id });
      const delivered = await getDeliveryById(ctx, { id });
      const { id: invoiceId } = await addInvoice(ctx, { partyId, businessDate: days.deliver, notes: null,
        lines: delivered.lines.map((l) => ({ deliveryLineId: l.id, qty: q(String(l.qty)) })) });
      await postInvoiceNow(ctx, { id: invoiceId });
      return invoiceId;
    });
  };
  const fleetInvoice = await sell(parties.fleet, [{ itemId: items.city, qty: '4', price: '72000' }], { order: '2026-10-08', deliver: '2026-10-12' },
    '2026-10-06');
  const dealerInvoice = await sell(parties.dealer, [{ itemId: items.pro, qty: '2', price: '99000' }, { itemId: items.battery, qty: '2', price: '24000' }],
    { order: '2026-10-14', deliver: '2026-10-16' });
  const walkInInvoice = await sell(parties.walkIn, [{ itemId: items.city, qty: '1', price: '72000' }], { order: '2026-10-22', deliver: '2026-10-22' });
  const cash = await system('cash');
  await run(async (ctx) => {
    const receive = async (partyId: string, invoiceId: string, amount: string, on: string, accountId: string) => {
      const { id } = await recordPayment(ctx, { kind: 'receipt', partyId, businessDate: on, amount: money(amount), accountId });
      await allocatePayment(ctx, { id, businessDate: on, lines: [{ documentTable: 'invoices', documentId: invoiceId, amount: money(amount) }] });
    };
    await receive(parties.fleet, fleetInvoice, '302400', '2026-10-26', bank); // paid in full: 4 × 72,000 + 5%
    await receive(parties.dealer, dealerInvoice, '100000', '2026-10-28', bank); // part paid, the rest shows as owed
    await receive(parties.walkIn, walkInInvoice, '9000', '2026-10-22', cash); // a cash deposit; the rest on credit
  });

  // Expenses: the showroom's rent with GST, and a courier paid in cash.
  await run(async (ctx) => {
    const parentId = await system('round_off');
    const head = async (name: string) => (await addAccount(ctx, { name, parentId })).id;
    const rent = await head('Rent');
    const courier = await head('Courier and postage');
    const category = async (name: string, accountId: string) => (await addExpenseCategory(ctx, { name, credit: 'allowed', blockedClause: null,
      accountIds: [accountId] })).id;
    const spend = async (o: { supplierId: string | null; supplierGstin: string | null; number: string; on: string; pay: string; accountId: string;
      categoryId: string; taxable: string; gstRate: string; cgst: string; sgst: string; total: string; sac?: string }) => {
      const { id } = await addExpense(ctx, { businessDate: o.on, supplierId: o.supplierId, supplierInvoiceNumber: o.number, supplierInvoiceDate: o.on,
        supplierGstin: o.supplierGstin, payFromAccountId: o.pay, statedTotal: money(o.total), fileId: await attachment('expense_bill', o.number), notes: null,
        lines: [{ categoryId: o.categoryId, accountId: o.accountId, description: null, taxable: money(o.taxable), gstRate: percentString().parse(o.gstRate),
          cgst: money(o.cgst), sgst: money(o.sgst), igst: money('0'), ...(o.sac === undefined ? {} : { sac: o.sac }) }] });
      await postExpenseNow(ctx, { id });
    };
    await spend({ supplierId: parties.landlord, supplierGstin: gstin('27', 'ZZZFE0006F'), number: 'SE/RENT/10', on: '2026-10-01', pay: bank, accountId: rent,
      categoryId: await category('Rent', rent), taxable: '45000', gstRate: '18', cgst: '4050', sgst: '4050', total: '53100', sac: '9972' });
    await spend({ supplierId: null, supplierGstin: null, number: 'CR-2210', on: '2026-10-18', pay: cash, accountId: courier,
      categoryId: await category('Courier', courier), taxable: '850', gstRate: '0', cgst: '0', sgst: '0', total: '850' });
  });

  // The month reads as returns, and the books agree with themselves; otherwise nothing is marked and CI goes red.
  const month = '2026-10';
  const problems = await runInTransaction(db, { readOnly: true, isolation: 'repeatable read' }, me, randomUUID(), async (ctx) => {
    await gstr1Of(ctx, { month });
    await gstr3bOf(ctx, { month });
    return (await checkBooks(ctx, {})).problems;
  });
  if (problems.length > 0) throw new Error(`The books check found ${problems.length} problem(s) after seeding:\n${JSON.stringify(problems, null, 2)}`);
  await asOwner('insert into radcore.settings (key, value) values ($1, $2)', [SAMPLE_MARKER, JSON.stringify({ month, seededBy: 'tools/sample-data.ts' })]);
  return { people, month };
}

if (import.meta.main) {
  const need = (name: string) => {
    const v = process.env[name];
    if (!v) throw new Error(`${name} is not set`);
    return v;
  };
  const done = await seedSampleData({ appUrl: need('SAMPLE_DATABASE_URL'), ownerUrl: need('SAMPLE_OWNER_URL'), password: need('SAMPLE_PASSWORD') });
  // Addresses only: the password is the secret the job was given, and is never printed.
  console.log(done === 'already' ? 'sample data already there: nothing done'
    : `sample data seeded for ${done.month}; sign in as ${done.people.map((p) => p.email).join(', ')}`);
}
