// RAD-115 PR 2 (Sarthak's "Hold, then complete"; the architect's ruling) on a real PostgreSQL, as the runtime login: a
// quick bill that needs an approval is held, approved by someone else, and completed as held. Each test's item, place,
// stock, list and named party are committed; the bill runs in one transaction that is rolled back, with the company
// profile set there (company.test.ts needs the row unset), and the approver decides in that same transaction (actingAs).
import { randomBytes, randomUUID } from 'node:crypto';
import {
  addParty, JOURNAL_SERIES, openFinancialYear, partyReceivable, postEntry, RECEIPT_SERIES, recordPayment, setCreditTerms, systemAccountId, systemPartyId,
  toCollectPage,
} from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, sightOf, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import { AppError, decideApproval, holdSeries, listPendingApprovals, principalId, Settings, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  askOrderOverride, completeBillNow, confirmOrderNow, dropOrder, getDeliveryById, getInvoiceById, heldBillsPage, holdBillNow, ORDER_SERIES, orderOverride,
} from '@radcore/lib-sales';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rawOf } from '../packages/db/src/tx.ts';
import { mayUse } from '../packages/lib-platform/src/scope.ts';
import { takeBooksTurn } from './books-turn.ts';
import { priceListFrom } from './price-list-fixture.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';
import { owners } from './owner-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: ['items:write', 'locations:write', 'gst:write', 'cost:read',
  'parties:write', 'parties:manage'] };
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const q = (s: string) => quantityString().parse(s);
const m = (s: string) => moneyString().parse(s);
const mobile = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
class RolledBack extends Error {}

/** The same transaction, acting as `p`: its key checks, and the principal the audit trail records. Test-only. */
async function actingAs(ctx: Ctx, p: Principal): Promise<Ctx> {
  await rawOf(ctx.tx).execute(sql`select set_config('app.principal', ${principalId(p)}, true)`);
  const can = (permission: string, record?: { owner: string }) => mayUse(p, permission, record);
  const see = (permission: string, record: { owner: string }) => {
    if (!can(permission, record)) throw new AppError('not_found', 'Not found');
  };
  return Object.freeze({ ...ctx, principal: p, can, see, shows: sightOf(p.permissions) });
}

describe.skipIf(!url || !superUrl)('held quick bills', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  beforeAll(() => owners(su, staff));
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  // A refusal's code; anything else (a 40P01) fails the test where it happened, not as 25P02 later (auditor-2 on #389).
  const failure = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => {
    if (e instanceof AppError) return e.code;
    throw e;
  });
  // The counter role's own grants; and an approver committed before any request they decide (approver_too_new).
  const counter = async (): Promise<Principal> => {
    const { rows } = await su.query<{ permission: string; scope: string }>("select permission, scope from radcore.role_grants where role = 'counter'");
    const clerk: Principal = { kind: 'user', userId: randomUUID(), role: 'counter', permissions: rows.map((r) => r.permission),
      ownScope: rows.filter((r) => r.scope === 'own').map((r) => r.permission) };
    await owners(su, clerk);
    return clerk;
  };
  const approver = async (): Promise<Principal> => {
    const { rows } = await pool.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Approver', 'owner' from p returning id`, [`holds-${randomUUID()}@example.test`]);
    return { kind: 'user', userId: rows[0]?.id ?? '', permissions: ['sales:override', 'sales:read'], role: 'owner' };
  };

  /** A store holding 10 PADs rated 18% at 200.00 each, a list selling them at 345.00, and a customer allowed `limit`, whose
   * phone is `phone` when given. */
  async function setup(limit: string | null, phone?: string) {
    // The approver first, well before any request: decideApproval compares times as milliseconds (approver_too_new).
    const boss = await approver();
    const made = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const hsn = `8716${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('18'), source: 'Notification 1/2017-CT(R)', note: null, reason: 'Test' });
      const { id: itemId } = await addItem(ctx, { sku: `H-${tag()}`, name: 'Pad', categoryId, hsn, unit: 'NOS', barcode: null, serialised: false,
        hasChassis: false, purchasePrice: unitPriceString().parse('200') });
      const { id: placeId } = await addPlace(ctx, { code: `L${tag()}`, name: `Showroom ${tag()}`, kind: 'store' });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId, locationId: placeId,
        qty: q('10'), rate: unitPriceString().parse('200'), batches: [{ batchNo: 'B1', qty: q('10') }] }] });
      const { id: partyId } = await addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: phone ?? null, email: null, addressLine1: '1 Main Road', addressLine2: null, city: 'Pune', pincode: '411001' });
      if (limit !== null) await setCreditTerms(ctx, { id: partyId, creditDays: 30, creditLimit: m(limit), reason: 'Test' });
      return { itemId, placeId, partyId };
    });
    const listId = await priceListFrom(su, DATE, { [made.itemId]: '345' });
    const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [made.itemId]);
    return { ...made, listId, batchId: batch?.id ?? '', boss };
  }
  type At = Awaited<ReturnType<typeof setup>>;
  /** In one rolled-back transaction as a counter person, with the company set and the test's list the default. */
  async function atCounter<R>(at: At, fn: (ctx: Ctx, approve: (h: { approvalId: string; versionHash: string }) => Promise<void>) => Promise<R>) {
    const [clerk, boss] = [await counter(), at.boss];
    let out: R | undefined;
    await run(async (raw) => {
      // One rolled-back books transaction at a time (RAD-76), under the committed company profile (tools/test-database.ts).
      await takeBooksTurn(raw);
      const ctx = { ...raw, settings: new Settings([{ key: 'sales.default_price_list', value: at.listId }]) };
      const approve = async (h: { approvalId: string; versionHash: string }) => {
        await decideApproval(await actingAs(ctx, boss), orderOverride, h.approvalId, { decision: 'approve', versionHash: h.versionHash });
        await actingAs(ctx, clerk);
      };
      out = await fn(ctx, approve);
      throw new RolledBack();
    }, clerk).catch((e: unknown) => {
      if (!(e instanceof RolledBack)) throw e;
    });
    return out as R;
  }
  type Pay = Parameters<typeof holdBillNow>[1]['payments'][number];
  type Buyer = { name: string; phone: string; addressLine1?: string; city?: string; pincode?: string };
  const hold = (ctx: Ctx, at: At, qty: string, payments: Pay[], partyId?: string, rate = '345', buyer?: Buyer) => holdBillNow(ctx, {
    ...(partyId === undefined ? {} : { partyId }), ...(buyer === undefined ? {} : { buyer }),
    businessDate: DATE, locationId: at.placeId, notes: null, payments, lines: [{ itemId: at.itemId, qty: q(qty), rate: unitPriceString().parse(rate),
      discountPercent: percentString({ max: '100' }).parse('0'), batches: [{ batchId: at.batchId, qty: q(qty) }], serials: [] }] });
  const complete = (ctx: Ctx, orderId: string, approvalCodes: string[] = []) => completeBillNow(ctx, { orderId, businessDate: DATE, approvalCodes });
  // A test that draws a journal or receipt number before completing a bill takes the order's turn first, in ADR-006 §1's
  // order, as completing does: else it holds the journal's turn and wants the order's, against another file's save that
  // holds the order's and draws the journal (40P01 on #389, RAD-76). Only then, so the turns aren't held all test long.
  const orderTurnFirst = (ctx: Ctx) => holdSeries(ctx, [ORDER_SERIES, JOURNAL_SERIES, RECEIPT_SERIES]);
  const cash = (amount: string): Pay => ({ method: 'cash', amount: m(amount) });

  // 3 PADs: 1,221.00. 200.00 paid now leaves 1,021.00 owed, over a 500.00 limit: held, approved, then sold as held.
  it('holds a named party’s bill over its limit, and completes it once approved with the planned payments', async () => {
    const at = await setup('500');
    const out = await atCounter(at, async (ctx, approve) => {
      const h = await hold(ctx, at, '3', [cash('200'), { method: 'card', amount: m('100') }], at.partyId);
      const early = await failure(complete(ctx, h.orderId, ['A1B2C3']));
      await approve(h);
      const b = await complete(ctx, h.orderId, ['A1B2C3']);
      const inv = await getInvoiceById(ctx, { id: b.invoice.id });
      return { status: h.status, early, b: [b.total, b.paid, b.left, b.receipts.length], inv: [inv.status, inv.total],
        again: await failure(complete(ctx, h.orderId, ['A1B2C3'])) };
    });
    expect(out).toEqual({ status: 'pending_override', early: 'needs_override', b: ['1221.00', '300.00', '921.00', 2], inv: ['posted', '1221.00'],
      again: 'not_held' });
  });

  it('refuses the approval once the party’s balance has moved, a held order confirmed outside the quick bill, and a card with no code', async () => {
    const at = await setup('200');
    const out = await atCounter(at, async (ctx, approve) => {
      // At 150.00, below its 200.00 cost and its list: 3 come to 531.00, 300.00 planned leaves 231.00 owed, over a 200.00 limit.
      const h = await hold(ctx, at, '3', [cash('200'), { method: 'card', amount: m('100') }], at.partyId, '150');
      await approve(h);
      const outside = await failure(confirmOrderNow(ctx, { id: h.orderId }));
      const noCode = await failure(complete(ctx, h.orderId));
      // The party pays 700.00 more in between: it's under its limit now, so the approved issues aren't the ones it has.
      await orderTurnFirst(ctx);
      await recordPayment(ctx, { kind: 'receipt', partyId: at.partyId, businessDate: DATE, amount: m('700'), accountId: await systemAccountId(ctx, 'cash') });
      return [outside, noCode, await failure(complete(ctx, h.orderId, ['A1B2C3']))];
    });
    expect(out).toEqual(['quick_bill_held', 'approval_code_required', 'version_changed']);
  });

  // D-105: the named scooter cost 400.00, over the 345.00 it sells for, while the PADs' average is 200.00: the owner's
  // approval of the held bill covers its order, delivery and invoice.
  it('completes a held bill naming a unit that cost more than its price, once approved', async () => {
    const at = await setup('100000');
    const serial = `DEAR-${tag()}`;
    const itemId = await run(async (ctx) => {
      const { rows: [like] } = await su.query<{ category_id: string; hsn: string }>('select category_id, hsn from radcore.items where id = $1', [at.itemId]);
      const { id } = await addItem(ctx, { sku: `S-${tag()}`, name: 'Made-up scooter', categoryId: like?.category_id ?? '', hsn: like?.hsn ?? '',
        unit: 'NOS', barcode: null, serialised: true, hasChassis: false });
      await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: DATE, ins: [{ itemId: id, locationId: at.placeId,
        qty: q('1'), rate: unitPriceString().parse('400'), batches: [{ batchNo: 'S1', qty: q('1') }], units: [{ serialNo: serial }] }] });
      return id;
    });
    // Read once committed: the superuser's connection doesn't see the open transaction.
    const { rows: [batch] } = await su.query<{ id: string }>('select id from radcore.batches where item_id = $1', [itemId]);
    const batchId = batch?.id ?? '';
    const listId = await priceListFrom(su, DATE, { [itemId]: '345' });
    const out = await atCounter({ ...at, listId }, async (ctx, approve) => {
      const h = await holdBillNow(ctx, { partyId: at.partyId, businessDate: DATE, locationId: at.placeId, notes: null, payments: [cash('407')],
        lines: [{ itemId, qty: q('1'), rate: unitPriceString().parse('345'), discountPercent: percentString({ max: '100' }).parse('0'),
          batches: [{ batchId, qty: q('1') }], serials: [serial] }] });
      await approve(h);
      const b = await complete(ctx, h.orderId);
      // RAD-278: goods taken at the counter have no courier to add, and the delivery says so.
      return [h.status, b.total, (await getDeliveryById(ctx, { id: b.delivery.id })).handedOver];
    });
    expect(out).toEqual(['pending_override', '407.00', true]);
  });

  // auditor-2 on #318: the plan is checked before anything is written, since a hold keeps it for good (its row and its
  // audit trail): no card digits in a bank payment's reference, and only an account that takes money.
  it('refuses card digits in a planned reference, or an account that takes no money, with no hold written', async () => {
    const at = await setup('200');
    const out = await atCounter(at, async (ctx) => {
      const bank = (accountId: string, reference?: string): Pay => ({ method: 'bank', amount: m('100'), accountId, ...(reference === undefined ? {} : { reference }) });
      const card = await failure(hold(ctx, at, '1', [bank(await systemAccountId(ctx, 'bank'), '4111 1111 1111 1111')], at.partyId));
      const sales = await failure(hold(ctx, at, '1', [bank(await systemAccountId(ctx, 'sales'))], at.partyId));
      const rows = await rawOf(ctx.tx).execute(sql`select count(*)::int as n from radcore.quick_bill_holds h join radcore.sales_orders o on o.id = h.order_id
        where o.party_id = ${at.partyId}`) as unknown as { rows: { n: number }[] };
      return [card, sales, rows.rows[0]?.n];
    });
    expect(out).toEqual(['looks_like_card_number', 'not_money_account', 0]);
  });

  // RAD-255: a held bill keeps how the goods leave, and its due date becomes the completion date once that has passed.
  it('completes a held sent bill after its due date: taxed where it goes, its courier kept, due that day', async () => {
    const at = await setup('100000');
    const out = await atCounter(at, async (ctx, approve) => {
      const h = await holdBillNow(ctx, { partyId: at.partyId, businessDate: DATE, locationId: at.placeId, notes: null, payments: [],
        lines: [{ itemId: at.itemId, qty: q('1'), rate: unitPriceString().parse('150'), discountPercent: percentString({ max: '100' }).parse('0'),
          batches: [{ batchId: at.batchId, qty: q('1') }], serials: [] }], dueDate: '2026-11-20',
        handover: { to: 'sent', shipTo: { name: 'Site office', address: '3 Station Road', stateCode: '29' },
          courier: { name: 'Blue Dart', trackingNumber: null } } });
      await approve(h);
      const b = await completeBillNow(ctx, { orderId: h.orderId, businessDate: '2026-11-25', approvalCodes: [] });
      const inv = await getInvoiceById(ctx, { id: b.invoice.id });
      return { due: inv.dueDate, tax: [inv.cgst, inv.igst, inv.shipTo?.name],
        courier: (await getDeliveryById(ctx, { id: b.delivery.id })).courier, handedOver: (await getDeliveryById(ctx, { id: b.delivery.id })).handedOver };
    });
    expect(out).toEqual({ due: '2026-11-25', tax: ['0.00', '27.00', 'Site office'], courier: { name: 'Blue Dart', trackingNumber: null, deliveredOn: null }, handedOver: false });
  });

  // RC-190's hold and recall (the architect on RAD-115): the till finds its held bills, at the order's scope; a list
  // shows no payment's reference; and deleting the draft order throws the hold away, its request with it.
  it('lists held bills at the order’s scope with no reference, and deleting the order drops the hold and its request', async () => {
    const at = await setup('200');
    const out = await atCounter(at, async (ctx) => {
      const h = await hold(ctx, at, '1', [{ method: 'bank', amount: m('100'), accountId: await systemAccountId(ctx, 'bank'), reference: 'UTR123456' }], at.partyId);
      const mine = (await heldBillsPage(ctx, { limit: 200, filter: {} })).items.find((b) => b.orderId === h.orderId);
      const me = ctx.principal as Extract<Principal, { kind: 'user' }>;
      const other = await actingAs(ctx, { ...me, userId: randomUUID(), ownScope: ['invoices:write'] });
      const seenByOther = (await heldBillsPage(other, { limit: 200, filter: {} })).items.some((b) => b.orderId === h.orderId);
      const whole = await actingAs(ctx, { ...me, userId: randomUUID() });
      const seenAtAll = (await heldBillsPage(whole, { limit: 200, filter: {} })).items.some((b) => b.orderId === h.orderId);
      await actingAs(ctx, ctx.principal);
      const queued = async () => (await listPendingApprovals(await actingAs(ctx, at.boss), orderOverride, { limit: 200 })).items.some((a) => a.recordId === h.orderId);
      const before = await queued();
      await actingAs(ctx, ctx.principal);
      await dropOrder(ctx, { id: h.orderId });
      const holds = await rawOf(ctx.tx).execute(sql`select count(*)::int as n from radcore.quick_bill_holds where order_id = ${h.orderId}`) as unknown as { rows: { n: number }[] };
      return { mine: mine && { payments: mine.payments, approval: mine.approval, items: mine.items, party: mine.partyId === at.partyId },
        seenByOther, seenAtAll, before, holds: holds.rows[0]?.n, after: await queued() };
    });
    expect(out).toEqual({ mine: { payments: [{ method: 'bank', amount: '100.00' }], approval: 'waiting', items: 1, party: true },
      seenByOther: false, seenAtAll: true, before: true, holds: 0, after: false });
  });

  // auditor-2 on #325: the held list pages on created_at's microseconds, so a page's last bill never comes back on the
  // next. Two holds in one transaction share their moment, and the order id breaks the tie.
  it('pages the held bills one at a time with no bill twice', async () => {
    const at = await setup('200');
    const out = await atCounter(at, async (ctx) => {
      const held = [(await hold(ctx, at, '1', [cash('100')], at.partyId)).orderId, (await hold(ctx, at, '1', [cash('100')], at.partyId)).orderId];
      const seen: string[] = [];
      let after: string | undefined;
      for (let n = 0; n < 50; n += 1) {
        const page = await heldBillsPage(ctx, { limit: 1, filter: {}, ...(after === undefined ? {} : { after }) });
        seen.push(...page.items.map((b) => b.orderId));
        if (page.next === null) break;
        after = page.next;
      }
      return { held, mine: seen.filter((id) => held.includes(id)), repeats: seen.length - new Set(seen).size };
    });
    // Both holds come back, each once (auditor-2 on #325).
    expect([out.mine.toSorted(), out.repeats]).toEqual([out.held.toSorted(), 0]);
  });

  it('refuses a walk-in hold short of the bill, and a hold of a bill that needs no approval', async () => {
    const at = await setup('100000');
    const out = await atCounter(at, async (ctx) => [await failure(hold(ctx, at, '3', [cash('1000')])),
      await failure(hold(ctx, at, '3', [cash('1221')], at.partyId))]);
    expect(out).toEqual(['walk_in_pays_in_full', 'no_override_needed']);
  });
  // The architect's (a): an approval holds only for what was owed then. Approved at 231.00 over a 200.00 limit, then the
  // party owes 5,000.00 more (a test entry, Dr Debtors, Cr Sales): refused; approved again, it completes.
  it('refuses to complete once the party owes more than when it was approved, and completes once approved again', async () => {
    const at = await setup('200');
    const out = await atCounter(at, async (ctx, approve) => {
      const h = await hold(ctx, at, '1', [cash('100')], at.partyId);
      await approve(h);
      await orderTurnFirst(ctx);
      await postEntry(ctx, { kind: 'invoice', businessDate: DATE, source: { table: 'invoices', id: randomUUID() },
        lines: [{ account: { system: 'debtors' }, partyId: at.partyId, debit: m('5000') }, { account: { system: 'sales' }, credit: m('5000') }] });
      const grown = await failure(complete(ctx, h.orderId));
      const again = await askOrderOverride(ctx, { id: h.orderId });
      await approve({ approvalId: again.id, versionHash: again.versionHash });
      return [grown, (await complete(ctx, h.orderId)).left];
    });
    expect(out).toEqual(['version_changed', '307.00']);
  });

  // The architect's re-ruling on Sarthak's "Allow with approval": a walk-in who leaves a balance is named, and the bill
  // goes to that customer through the ordinary credit approval; the Counter customer itself never owes anything.
  it('holds a walk-in’s balance on a new named customer, approved and completed, and on To collect; the Counter customer owes nothing', async () => {
    const at = await setup('100000');
    const out = await atCounter(at, async (ctx, approve) => {
      const h = await hold(ctx, at, '1', [cash('100')], undefined, '345', { name: 'Ravi Kumar', phone: mobile() });
      await approve(h);
      const b = await complete(ctx, h.orderId);
      const inv = await getInvoiceById(ctx, { id: b.invoice.id });
      const due = await toCollectPage({ ...ctx, can: () => true }, { limit: 200, filter: {} });
      const walkIn = await systemPartyId(ctx, 'walk_in');
      return { left: b.left, party: inv.partyName, collect: due.items.some((i) => i.partyId === inv.partyId),
        walkIn: (await partyReceivable(ctx, walkIn, DATE, 0)).outstanding };
    });
    expect(out).toEqual({ left: '307.00', party: 'Ravi Kumar', collect: true, walkIn: '0.00' });
  });

  // Rule 46 at the hold (the architect's review of #346): from sales.b2c_details_limit (50,000.00) a new buyer is named with
  // their address before the bill is held, not when its invoice posts. One at 60,000.00 and 5% is 63,000.00.
  it('asks a new buyer of a bill from 50,000 for their address at the hold (buyer_details_required)', async () => {
    const at = await setup('100000');
    const out = await atCounter(at, async (ctx) => {
      const bare = await failure(hold(ctx, at, '1', [cash('100')], undefined, '60000', { name: 'Ravi Kumar', phone: mobile() }));
      const named = await hold(ctx, at, '1', [cash('100')], undefined, '60000', { name: 'Asha Rao', phone: mobile(),
        addressLine1: '1 Main Road', city: 'Pune', pincode: '411001' });
      return [bare, named.status];
    });
    expect(out).toEqual(['buyer_details_required', 'pending_override']);
  });

  it('offers the customer who has the phone already, and refuses to ask without sales:counter_credit', async () => {
    const known = mobile();
    const at = await setup('100000', known);
    const out = await atCounter(at, async (ctx) => {
      // The refusal names no one: the screen finds the customer through GET /parties' phone filter (the architect on #318).
      const taken = await hold(ctx, at, '1', [cash('100')], undefined, '345', { name: 'Someone', phone: known })
        .then(() => [], (e: AppError) => [e.code, ...e.issues.map((i) => i.message)]);
      const minus = async (key: string) => actingAs(ctx, { ...ctx.principal, permissions: ctx.principal.permissions.filter((p) => p !== key) });
      return [...taken, await failure(hold(await minus('sales:counter_credit'), at, '1', [cash('100')], undefined, '345', { name: 'Ravi', phone: mobile() })),
        await failure(hold(await minus('parties:contact'), at, '1', [cash('100')], undefined, '345', { name: 'Ravi', phone: mobile() }))];
    });
    expect(out).toEqual(['buyer_has_party', 'Choose the customer with this phone', 'forbidden', 'forbidden']);
  });
});
