// RAD-112 (M3-08; ADR-007 §1, §3, §4; RC-111, RC-125) on a real PostgreSQL, as the runtime login: quotes and orders.
// A quote is sent with its number and accepted into a draft order; an order is confirmed with its number and closed,
// short with a reason, or cancelled with one. Dates aren't after today nor before their source; a party must be one we
// sell to, and an item's quantity must fit its unit. A role holding the keys only over its own documents lists only
// those. Each test makes its own party and item, so the shuffled order doesn't matter.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear, setCreditTerms } from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { AppError, decideApproval, rowsWithTexts, showApproval, Settings, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  acceptQuoteNow, addOrder, addQuote, askOrderOverride, orderOverride, cancelOrderNow, dropOrder, changeOrder, changeQuote, closeOrderNow, confirmOrderNow, getOrderById, getQuoteById,
  listOrdersPage, listQuotesPage, orderCounts, quotePrint, quoteCounts, salePrice, sendQuoteNow,
} from '@radcore/lib-sales';
import { createQuote } from '@radcore/lib-sales/contract';
import { putGstRate } from '@radcore/lib-gst';
import { addCategory, addItem } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { priceListFrom } from './price-list-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156); the services bound dates by the real one.
const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'parties:write', 'parties:manage', 'items:write', 'cost:read', 'gst:write'];
const person = (ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: KEYS, ownScope });
const tag = () => randomBytes(6).toString('hex').toUpperCase();
const line = (itemId: string, qty = '2') => ({ itemId, qty: quantityString().parse(qty), rate: unitPriceString().parse('61250'),
  discountPercent: percentString({ max: '100' }).parse('0') });

describe.skipIf(!url || !superUrl)('quotes and orders', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const staff = person();
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));

  // A party we sell to (or, with `kinds`, another), and an item counted whole.
  // With a price list on the party pricing the item at `listRate` (the lines' 61,250.00 by default; null leaves it off
  // the list): a priced line with no list rate needs approval (the architect's #256).
  async function setup(kinds: string[] = ['customer'], list: { listRate?: string | null; taxInclusive?: boolean } = {}) {
    const at = await run(async (ctx) => {
      await openFinancialYear(ctx, DATE);
      const { id: partyId } = await addParty(ctx, { name: `Party ${tag()}`, kinds: kinds as never, gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
      // Credit enough for any order here: a party with no limit set has no credit (Sarthak on RAD-111).
      await setCreditTerms(ctx, { id: partyId, creditDays: 30, creditLimit: moneyString().parse('10000000'), reason: 'Test terms' });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      // An HSN of its own, rated from the test's day, so no other file's rate is the one in force for it (RC-115).
      const hsn = `8711${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      // Priced below the lines' 61,250.00, so the price check passes: only credit stops an order here.
      const { id: itemId } = await addItem(ctx, { sku: `Q-${tag()}`, name: 'Electric scooter', categoryId, hsn, unit: 'NOS',
        barcode: null, serialised: false, hasChassis: false, purchasePrice: unitPriceString().parse('50000') });
      return { partyId, itemId };
    });
    const listRate = list.listRate === undefined ? '61250' : list.listRate;
    await priceListFrom(su, DATE, listRate === null ? {} : { [at.itemId]: listRate },
      { partyId: at.partyId, ...(list.taxInclusive === undefined ? {} : { taxInclusive: list.taxInclusive }) });
    return at;
  }

  it('sends a quote with its number, then accepts it into a draft order priced from the party’s list', async () => {
    const at = await setup();
    const { id } = await run((ctx) => addQuote(ctx, { partyId: at.partyId, businessDate: DATE, validUntil: null, notes: 'Two scooters',
      lines: [line(at.itemId)] }));
    const { number } = await run((ctx) => sendQuoteNow(ctx, { id }));
    expect(number).toMatch(/^QT\/\d{2}-\d{2}\/\d{5}$/);
    // A sent quote is no longer edited.
    expect(await code(run((ctx) => changeQuote(ctx, { id, partyId: at.partyId, businessDate: DATE, validUntil: null, notes: null,
      lines: [line(at.itemId, '1')] })))).toBe('wrong_status');
    const { orderId } = await run((ctx) => acceptQuoteNow(ctx, { id, businessDate: DATE }));
    const quote = await run((ctx) => getQuoteById(ctx, { id }));
    const order = await run((ctx) => getOrderById(ctx, { id: orderId }));
    expect([quote.status, order.status, order.number, order.quoteId, order.notes]).toEqual(['accepted', 'draft', null, id, 'Two scooters']);
    expect(order.lines.map((l) => [l.lineNo, l.itemId, l.qty, l.rate])).toEqual([[1, at.itemId, '2.000', '61250.000000']]);
    expect(await code(run((ctx) => acceptQuoteNow(ctx, { id, businessDate: DATE })))).toBe('wrong_status');
    // Priced from the party's list like any order (auditor-2 on #254): it confirms with no override needed.
    expect((await run((ctx) => confirmOrderNow(ctx, { id: orderId }))).number).toMatch(/^SO\//);
  });

  it('keeps a quote’s sections and notes in their places into its order, and they change no amount (RAD-228)', async () => {
    const at = await setup();
    const texts = [{ afterLine: 0, kind: 'section' as const, text: 'Showroom <b>stock</b> & more' }, { afterLine: 1, kind: 'note' as const, text: 'Delivery in two weeks' },
      { afterLine: 1, kind: 'note' as const, text: 'Colour as chosen' }];
    const quote = (withTexts: boolean) => run((ctx) => addQuote(ctx, { partyId: at.partyId, businessDate: DATE, validUntil: null, notes: null,
      lines: [line(at.itemId), line(at.itemId, '1')], ...(withTexts ? { texts } : {}) }));
    const [{ id }, { id: plain }] = [await quote(true), await quote(false)];
    expect((await run((ctx) => getQuoteById(ctx, { id }))).texts).toEqual(texts);
    // A rewrite replaces them; one past the last line, or a section over 100 characters, is refused.
    await run((ctx) => changeQuote(ctx, { id, partyId: at.partyId, businessDate: DATE, validUntil: null, notes: null, lines: [line(at.itemId), line(at.itemId, '1')], texts }));
    const body = { id, partyId: at.partyId, businessDate: DATE, validUntil: null, notes: null, lines: [line(at.itemId)] };
    expect(await code(run((ctx) => changeQuote(ctx, { ...body, texts: [{ afterLine: 2, kind: 'note', text: 'x' }] })))).toBe('invalid_input');
    expect(await code(run((ctx) => changeQuote(ctx, { ...body, texts: [{ afterLine: 0, kind: 'section', text: 'x'.repeat(101) }] })))).toBe('invalid_input');
    await run((ctx) => changeQuote(ctx, { ...body, lines: [line(at.itemId), line(at.itemId, '1')], texts }));
    await run((ctx) => sendQuoteNow(ctx, { id }));
    await run((ctx) => sendQuoteNow(ctx, { id: plain }));
    // The same lines come to the same amounts, with or without them.
    expect((await run((ctx) => getQuoteById(ctx, { id }))).amounts).toEqual((await run((ctx) => getQuoteById(ctx, { id: plain }))).amounts);
    // Sent, a quote's texts are as fixed as its lines: no route rewrites them.
    const other = [{ afterLine: 0, kind: 'note' as const, text: 'Changed' }];
    expect(await code(run((ctx) => changeQuote(ctx, { id, partyId: at.partyId, businessDate: DATE, validUntil: null, notes: null,
      lines: [line(at.itemId), line(at.itemId, '1')], texts: other })))).toBe('wrong_status');
    expect((await run((ctx) => getQuoteById(ctx, { id }))).texts).toEqual(texts);
    const { orderId } = await run((ctx) => acceptQuoteNow(ctx, { id, businessDate: DATE }));
    const order = await run((ctx) => getOrderById(ctx, { id: orderId }));
    expect(order.texts).toEqual(texts);
    expect((await run((ctx) => confirmOrderNow(ctx, { id: orderId }))).number).toMatch(/^SO\//);
    // A cancelled order's are fixed too.
    await run((ctx) => cancelOrderNow(ctx, { id: orderId, reason: 'Test' }));
    expect(await code(run((ctx) => changeOrder(ctx, { id: orderId, partyId: at.partyId, businessDate: DATE, notes: null,
      lines: [line(at.itemId), line(at.itemId, '1')], texts: other })))).toBe('wrong_status');
    expect((await run((ctx) => getOrderById(ctx, { id: orderId }))).texts).toEqual(texts);
    const long = 'x'.repeat(500);
    const wrapped = rowsWithTexts([], [{ afterLine: 0, kind: 'note', text: long }], () => []);
    expect(wrapped[0] !== undefined && 'span' in wrapped[0] ? wrapped[0].span.split('\n').map((s) => s.length) : []).toEqual([...Array(16).fill(30), 20]);
    const print = quotePrint.layout(await run((ctx) => quotePrint.read(ctx, id)), 'a4').find((b) => b.kind === 'table');
    expect(print?.kind === 'table' ? print.rows.map((r) => ('span' in r ? r.span : r[0])) : []).toEqual(['Showroom <b>stock</b> & more', '1', 'Delivery in two weeks', 'Colour as chosen', '2']);
  });

  it('leaves a draft’s texts as they are when a save sends none, moves one past the last line to it, and counts characters as the database does (RAD-228)', async () => {
    const at = await setup();
    const body = { partyId: at.partyId, businessDate: DATE, validUntil: null, notes: null };
    const { id } = await run((ctx) => addQuote(ctx, { ...body, lines: [line(at.itemId), line(at.itemId, '1'), line(at.itemId, '3')],
      texts: [{ afterLine: 0, kind: 'section', text: 'Top' }, { afterLine: 2, kind: 'note', text: 'After two' }, { afterLine: 3, kind: 'note', text: 'At the end' }] }));
    const texts = async () => (await run((ctx) => getQuoteById(ctx, { id }))).texts.map((t) => [t.afterLine, t.text]);
    // No texts sent: all kept. Cut to one line, those past it go to its end, in their order.
    await run((ctx) => changeQuote(ctx, { id, ...body, lines: [line(at.itemId), line(at.itemId, '1'), line(at.itemId, '3')] }));
    expect(await texts()).toEqual([[0, 'Top'], [2, 'After two'], [3, 'At the end']]);
    await run((ctx) => changeQuote(ctx, { id, ...body, lines: [line(at.itemId)] }));
    expect(await texts()).toEqual([[0, 'Top'], [1, 'After two'], [1, 'At the end']]);
    // An empty list removes them.
    await run((ctx) => changeQuote(ctx, { id, ...body, lines: [line(at.itemId)], texts: [] }));
    expect(await texts()).toEqual([]);
    // 100 emoji are 100 characters, so the section is taken (the database counts them so); 101 are refused, and a NUL or half a pair never gets in.
    const section = (text: string) => ({ afterLine: 0, kind: 'section' as const, text });
    await run((ctx) => changeQuote(ctx, { id, ...body, lines: [line(at.itemId)], texts: [section('😀'.repeat(100))] }));
    expect((await texts())[0]?.[1]).toBe('😀'.repeat(100));
    expect(await code(run((ctx) => changeQuote(ctx, { id, ...body, lines: [line(at.itemId)], texts: [section('😀'.repeat(101))] })))).toBe('invalid_input');
    expect(createQuote.input.safeParse({ ...body, lines: [line(at.itemId)], texts: [{ afterLine: 0, kind: 'note', text: '😀'.repeat(500) }] }).success).toBe(true);
    for (const bad of ['😀'.repeat(501), 'a\0b', 'a\ud800b']) {
      expect(createQuote.input.safeParse({ ...body, lines: [line(at.itemId)], texts: [{ afterLine: 0, kind: 'note', text: bad }] }).success).toBe(false);
    }
  });

  it('counts quotes and orders by status in the list’s scope, lists a quote’s orders, and names each line’s item (RAD-125)', async () => {
    const at = await setup();
    const mine = person(['sales:read', 'sales:write']);
    const make = (as: Principal = staff) => run((ctx) => addQuote(ctx, { partyId: at.partyId, businessDate: DATE, validUntil: null,
      notes: null, lines: [line(at.itemId)] }), as);
    const { id: sent } = await make();
    await run((ctx) => sendQuoteNow(ctx, { id: sent }));
    const { id: other } = await make();
    const { id: theirs } = await make(mine);
    const { orderId } = await run((ctx) => acceptQuoteNow(ctx, { id: sent, businessDate: DATE }));
    // Every status is answered, 0 where none; someone who works only their own counts only their own.
    expect((await run((ctx) => quoteCounts(ctx, { partyId: at.partyId }))).byStatus)
      .toEqual({ draft: 2, sent: 0, accepted: 1, declined: 0, expired: 0 });
    expect((await run((ctx) => quoteCounts(ctx, { partyId: at.partyId }), mine)).byStatus)
      .toEqual({ draft: 1, sent: 0, accepted: 0, declined: 0, expired: 0 });
    expect((await run((ctx) => orderCounts(ctx, { partyId: at.partyId }))).byStatus).toEqual({ draft: 1, confirmed: 0, closed: 0, cancelled: 0 });
    expect((await run((ctx) => orderCounts(ctx, { partyId: at.partyId }), mine)).byStatus).toEqual({ draft: 0, confirmed: 0, closed: 0, cancelled: 0 });
    // The orders a quote became, and none for one that became none.
    const ordersOf = async (quoteId: string) => (await run((ctx) => listOrdersPage(ctx, { filter: { quoteId }, limit: 50 }))).items.map((o) => o.id);
    expect([await ordersOf(sent), await ordersOf(other)]).toEqual([[orderId], []]);
    // And the quote names the order it became, but not to someone who may not open that order.
    expect([(await run((ctx) => getQuoteById(ctx, { id: sent }))).orderId, (await run((ctx) => getQuoteById(ctx, { id: other }))).orderId])
      .toEqual([orderId, null]);
    // Their own quote, which staff sent and accepted into an order of staff's: they see the quote, not the order.
    await run((ctx) => sendQuoteNow(ctx, { id: theirs }));
    const { orderId: staffs } = await run((ctx) => acceptQuoteNow(ctx, { id: theirs, businessDate: DATE }));
    expect([(await run((ctx) => getQuoteById(ctx, { id: theirs }), mine)).orderId, (await run((ctx) => getQuoteById(ctx, { id: theirs }))).orderId])
      .toEqual([null, staffs]);
    // Each line names its item, so a screen needn't look items up line by line.
    const named = (lines: readonly { sku: string; name: string }[]) => lines.map((l) => [l.sku.startsWith('Q-'), l.name]);
    expect(named((await run((ctx) => getQuoteById(ctx, { id: sent }))).lines)).toEqual([[true, 'Electric scooter']]);
    expect(named((await run((ctx) => getOrderById(ctx, { id: orderId }))).lines)).toEqual([[true, 'Electric scooter']]);
  });

  // A person, made now in a transaction of its own, as the approval engine reads their account's age (RAD-38).
  const newUser = async (permissions: string[], role = 'sales'): Promise<Principal> => {
    const { rows } = await pool.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Test person', $2 from p returning id`,
    [`sales-${randomUUID()}@example.test`, role]);
    return { kind: 'user', userId: rows[0]?.id ?? '', permissions, role };
  };
  // A role of the test's own with a discount limit, so no built-in role another file reads is changed.
  const roleWithLimit = async (percent: string): Promise<string> => {
    // A role key is letters and underscores (ck_roles_key).
    const key = `t_${[...randomBytes(10)].map((b) => String.fromCharCode(97 + (b % 26))).join('')}`;
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await c.query("insert into radcore.roles (key, name, description, second_factor_required) values ($1, $1, 'Test', false)", [key]);
      await c.query('insert into radcore.discount_limits (role, max_percent) values ($1, $2)', [key, percent]);
      await c.query('commit');
    } finally {
      c.release();
    }
    return key;
  };

  // M3-07 at confirmation (RC-061): a party with no credit stops the order until
  // someone else approves an override of exactly those issues; a changed line makes the approval stale.
  it('confirms an order over its checks only once someone else approved the override', async () => {
    const at = await setup();
    await run((ctx) => setCreditTerms(ctx, { id: at.partyId, creditDays: null, creditLimit: moneyString().parse('0'), reason: 'No credit' }));
    const maker = await newUser(KEYS);
    const approver = await newUser(['sales:override']);
    const { id } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }), maker);
    const refused = await run((ctx) => confirmOrderNow(ctx, { id }), maker).then(() => null, (e: unknown) => e as AppError);
    expect([refused?.code, refused?.issues.map((i) => i.code)]).toEqual(['needs_override', ['over_limit']]);
    const request = await run((ctx) => askOrderOverride(ctx, { id }), maker);
    expect(await code(run((ctx) => decideApproval(ctx, orderOverride, request.id, { decision: 'approve', versionHash: request.versionHash }), maker)))
      .toBe('own_request');
    await run((ctx) => decideApproval(ctx, orderOverride, request.id, { decision: 'approve', versionHash: request.versionHash }), approver);
    expect((await run((ctx) => confirmOrderNow(ctx, { id }), maker)).number).toMatch(/^SO\//);
  });

  // The architect on RAD-114: a draft thrown away takes its pending override request with it, superseded, so the
  // request never points at nothing; deciding it then answers not_pending.
  it('closes a draft order’s pending override as superseded when the draft is thrown away', async () => {
    const at = await setup();
    await run((ctx) => setCreditTerms(ctx, { id: at.partyId, creditDays: null, creditLimit: moneyString().parse('0'), reason: 'No credit' }));
    const maker = await newUser(KEYS);
    const approver = await newUser(['sales:override']);
    const { id } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }), maker);
    const request = await run((ctx) => askOrderOverride(ctx, { id }), maker);
    await run((ctx) => dropOrder(ctx, { id }), maker);
    expect(await code(run((ctx) => decideApproval(ctx, orderOverride, request.id, { decision: 'approve', versionHash: request.versionHash }),
      approver))).toBe('not_pending');
    expect((await su.query<{ status: string }>('select status from radcore.approvals where id = $1', [request.id])).rows[0]?.status).toBe('superseded');
  });

  it('refuses a save made from a read that another save has since passed (RAD-278, D-086)', async () => {
    const at = await setup();
    const input = { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] };
    const { id } = await run((ctx) => addOrder(ctx, input));
    const { version } = await run((ctx) => getOrderById(ctx, { id }));
    await run((ctx) => changeOrder(ctx, { id, version, ...input, notes: 'first' }));
    const second = await run((ctx) => changeOrder(ctx, { id, version, ...input, notes: 'second' })).then(() => null, (e: unknown) => e as AppError);
    expect(second?.code).toBe('version_changed');
    expect((await run((ctx) => getOrderById(ctx, { id }))).notes).toBe('first');
  });

  // RC-131: below the item's cost (its purchase price, with nothing on hand) stops a line, whatever the party's credit.
  it('stops a confirmation with a line priced below the item’s cost', async () => {
    // Listed at the line's own rate, so cost is the only thing it fails.
    const at = await setup(['customer'], { listRate: '40000' });
    const cheap = { ...line(at.itemId), rate: unitPriceString().parse('40000') };
    const { id } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [cheap] }));
    const refused = await run((ctx) => confirmOrderNow(ctx, { id })).then(() => null, (e: unknown) => e as AppError);
    expect([refused?.code, refused?.issues.map((i) => [i.code, i.path.join('.')])]).toEqual(['needs_override', [['below_cost', 'lines.0']]]);
    // Without cost:read the refusal doesn't say it's the cost, or anyone could find the cost by trying prices (RAD-278, D-095).
    const seller = await newUser(KEYS.filter((k) => k !== 'cost:read'), await roleWithLimit('5'));
    const theirs = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [cheap] }), seller);
    const told = await run((ctx) => confirmOrderNow(ctx, { id: theirs.id }), seller).then(() => null, (e: unknown) => e as AppError);
    expect([told?.code, told?.issues]).toEqual(['needs_override', []]);
  });

  // The architect on RAD-112: an order's discounts are judged by its maker's limit, whoever reads it, so what the
  // approver approves is what the maker's confirmation finds. A maker on 5% gives 8%; an approver on 10% approves it.
  it("judges an order's discount by its maker's limit, so an approver with a higher one approves what the maker confirms", async () => {
    // The party's list prices the item at the line's rate, so the 8% is all the discount there is (the architect on RAD-113).
    const at = await setup();
    const maker = await newUser(KEYS, await roleWithLimit('5'));
    const approver = await newUser(['sales:override'], await roleWithLimit('10'));
    const eight = { ...line(at.itemId), discountPercent: percentString({ max: '100' }).parse('8') };
    const { id } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [eight] }), maker);
    const refused = await run((ctx) => confirmOrderNow(ctx, { id }), maker).then(() => null, (e: unknown) => e as AppError);
    expect(refused?.issues.map((i) => i.code)).toEqual(['over_discount']);
    // The refusal says what was compared; the list price only to someone who may see prices (RAD-277).
    expect(refused?.issues[0]?.message).toMatch(/^Electric scooter: ₹61250(\.00)? less 8% is further below its list price than your discount limit allows$/);
    const priceReader = await run((ctx) => confirmOrderNow(ctx, { id }), { ...maker, permissions: [...maker.permissions, 'prices:read'] } as typeof maker)
      .then(() => null, (e: unknown) => e as AppError);
    expect(priceReader?.issues[0]?.message).toContain('its list price of ₹61250');
    const request = await run((ctx) => askOrderOverride(ctx, { id }), maker);
    // The sent copy holds the list price only for who may see prices; the hash is of the whole one for both (RAD-277).
    const seen = (who: typeof approver) => run((ctx) => showApproval(ctx, orderOverride, request.id), who);
    const bare = await seen(approver);
    const priced = await seen({ ...approver, permissions: [...approver.permissions, 'prices:read'] } as typeof approver);
    const listRates = (a: typeof bare) => (a.version as { figures: { lines: { listRate: string | null }[] } }).figures.lines.map((l) => l.listRate);
    expect([listRates(bare), listRates(priced).map(Number)]).toEqual([[null], [61250]]);
    expect([bare.currentHash, bare.changed, priced.changed]).toEqual([priced.currentHash, false, false]);
    await run((ctx) => decideApproval(ctx, orderOverride, request.id, { decision: 'approve', versionHash: request.versionHash }), approver);
    expect((await run((ctx) => confirmOrderNow(ctx, { id }), maker)).number).toMatch(/^SO\//);
  });

  it('lets a rate under the party’s own list price by less than a paisa through, and not by a paisa', async () => {
    const maker = await newUser(KEYS, await roleWithLimit('0'));
    const refusals = [];
    for (const listRate of ['61250.0076', '61250.0099', '61250.01']) {
      const at = await setup(['customer'], { listRate });
      const { id } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }), maker);
      refusals.push(await run((ctx) => confirmOrderNow(ctx, { id }), maker).then(() => [], (e: unknown) => (e as AppError).issues.map((i) => i.code)));
    }
    expect(refusals).toEqual([[], [], ['over_discount']]);
  });

  // Refs RAD-112 (the architect on RAD-113 and #256): a line's discount is measured from its party's list, never from a
  // rate typed on it, so a typed rate below the list with 0% discount is over a 0% limit; an item the list doesn't price
  // needs approval (no_list_rate); a tax-inclusive list is compared before its GST (64,312.50 at 5% is 61,250.00).
  it('measures a typed rate against the party’s list, and needs approval for an item off the list', async () => {
    const listed = await setup(['customer'], { listRate: '65000' });
    const unlisted = await setup(['customer'], { listRate: null });
    const inclusive = await setup(['customer'], { listRate: '64312.50', taxInclusive: true });
    // A party whose own list is switched off has no list rate either, as a switched-off default (auditor on #269).
    const offList = await setup(['customer']);
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.price_lists set active = false from p
      where id = (select price_list_id from radcore.party_price_lists where party_id = $1)`, [offList.partyId]);
    const maker = await newUser(KEYS, await roleWithLimit('0'));
    const confirm = async (at: { partyId: string; itemId: string }) => {
      const { id } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }), maker);
      return run((ctx) => confirmOrderNow(ctx, { id }), maker).then(() => 'ok', (e: unknown) => (e as AppError).issues.map((i) => i.code).join());
    };
    expect([await confirm(listed), await confirm(unlisted), await confirm(inclusive), await confirm(offList)])
      .toEqual(['over_discount', 'no_list_rate', 'ok', 'no_list_rate']);
  });

  it('makes an approved override stale when the order changes after it', async () => {
    const at = await setup();
    await run((ctx) => setCreditTerms(ctx, { id: at.partyId, creditDays: null, creditLimit: moneyString().parse('0'), reason: 'No credit' }));
    const maker = await newUser(KEYS);
    const approver = await newUser(['sales:override']);
    const { id } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }), maker);
    const request = await run((ctx) => askOrderOverride(ctx, { id }), maker);
    await run((ctx) => decideApproval(ctx, orderOverride, request.id, { decision: 'approve', versionHash: request.versionHash }), approver);
    await run((ctx) => changeOrder(ctx, { id, partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId, '3')] }), maker);
    expect(await code(run((ctx) => confirmOrderNow(ctx, { id }), maker))).toBe('needs_override');
  });

  it('confirms an order with its number, and closes it short only with a reason (RC-125)', async () => {
    const at = await setup();
    const { id } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }));
    expect(await code(run((ctx) => closeOrderNow(ctx, { id })))).toBe('wrong_status');
    const { number } = await run((ctx) => confirmOrderNow(ctx, { id }));
    expect(number).toMatch(/^SO\/\d{2}-\d{2}\/\d{5}$/);
    expect(await code(run((ctx) => closeOrderNow(ctx, { id })))).toBe('reason_required');
    expect(await run((ctx) => closeOrderNow(ctx, { id, reason: 'The customer took one elsewhere' }))).toEqual({ short: true });
    const order = await run((ctx) => getOrderById(ctx, { id }));
    expect([order.status, order.closeReason]).toEqual(['closed', 'The customer took one elsewhere']);
  });

  // ADR-006 §1's lock order (auditor-2 on #247): a confirmation holds the period before it locks the order, as a
  // delivery's posting does. While a period-lock move holds the period, the waiting confirmation hasn't locked the order,
  // so another can still take it; once the move is gone, the confirmation goes through.
  it('holds the period before it locks the order it confirms', async () => {
    const at = await setup();
    const { id } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }));
    // The confirmation on a pool of one connection, whose backend's pid is read first, so the wait below is for it and
    // not for another file's posting queued on the same row.
    const own = new pg.Pool({ connectionString: url, max: 1 });
    const first = await own.connect();
    const confirmPid = (await first.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid;
    first.release();
    const mover = await su.connect();
    try {
      await mover.query('begin');
      // ADR-006 §1's order, as holdPeriod takes it: the company row, then the period lock (RAD-76).
      await mover.query('select id from radcore.company for share');
      await mover.query('select id from radcore.period_lock where id = 1 for update');
      const confirming = runInTransaction(createDatabase(own), WRITE, staff, randomUUID(), (ctx) => confirmOrderNow(ctx, { id }))
        .then((r) => r.number, (e: unknown) => String(e));
      // Until that backend waits on a lock, for at most 4 s, so a failed run holds the period lock for less than other
      // files' tests wait.
      await vi.waitFor(async () => expect((await mover.query<{ w: string | null }>('select wait_event_type as w from pg_stat_activity where pid = $1',
        [confirmPid])).rows[0]?.w).toBe('Lock'), { timeout: 4_000, interval: 50 });
      const other = await pool.connect();
      try {
        await other.query('begin');
        expect((await other.query('select id from radcore.sales_orders where id = $1 for update nowait', [id])).rowCount).toBe(1);
        await other.query('rollback');
      } finally {
        other.release();
      }
      await mover.query('rollback');
      expect(await confirming).toMatch(/^SO\//);
    } finally {
      // Whatever failed, the move's lock goes before its connection returns to the pool (a second rollback is a no-op).
      await mover.query('rollback');
      mover.release();
      await own.end();
    }
  }, 30_000);

  it('cancels a confirmed order with a reason, never a draft', async () => {
    const at = await setup();
    const { id } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }));
    expect(await code(run((ctx) => cancelOrderNow(ctx, { id, reason: 'Wrong party' })))).toBe('wrong_status');
    await run((ctx) => confirmOrderNow(ctx, { id }));
    await run((ctx) => cancelOrderNow(ctx, { id, reason: 'The customer changed their mind' }));
    const order = await run((ctx) => getOrderById(ctx, { id }));
    expect([order.status, order.closeReason]).toEqual(['cancelled', 'The customer changed their mind']);
  });

  // ADR-007 §4 (RC-111): not after today, and an order not before its quote.
  it('refuses a date after today, and an order dated before its quote', async () => {
    const at = await setup();
    const [future, dayBefore] = ['2099-01-01', '2026-11-14'];
    expect(await code(run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: future, notes: null, lines: [line(at.itemId)] }))))
      .toBe('date_in_future');
    const { id } = await run((ctx) => addQuote(ctx, { partyId: at.partyId, businessDate: DATE, validUntil: null, notes: null,
      lines: [line(at.itemId)] }));
    await run((ctx) => sendQuoteNow(ctx, { id }));
    expect(await code(run((ctx) => acceptQuoteNow(ctx, { id, businessDate: dayBefore })))).toBe('date_before_source');
  });

  it('sells only to a party we sell to, and only in quantities its items’ units allow', async () => {
    const supplier = await setup(['supplier']);
    expect(await code(run((ctx) => addOrder(ctx, { partyId: supplier.partyId, businessDate: DATE, notes: null,
      lines: [line(supplier.itemId)] })))).toBe('not_a_customer');
    expect(await code(run((ctx) => addOrder(ctx, { partyId: randomUUID(), businessDate: DATE, notes: null,
      lines: [line(supplier.itemId)] })))).toBe('unknown_party');
    const at = await setup();
    expect(await code(run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
      lines: [line(at.itemId, '1.5')] })))).toBe('quantity_too_precise');
    expect(await code(run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
      lines: [line(randomUUID())] })))).toBe('unknown_item');
  });

  // E7 (ADR-001 §6a): a role holding the sales keys only over its own documents lists and opens only its own.
  it('lists and opens only their own orders for a role holding the keys at own scope', async () => {
    const at = await setup();
    const mine = person(['sales:read', 'sales:write']);
    const { id: theirs } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }));
    const { id: own } = await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }), mine);
    const listed = await run((ctx) => listOrdersPage(ctx, { filter: { partyId: at.partyId }, limit: 50 }), mine);
    expect(listed.items.map((o) => o.id)).toEqual([own]);
    expect(await code(run((ctx) => getOrderById(ctx, { id: theirs }), mine))).toBe('not_found');
    const all = await run((ctx) => listOrdersPage(ctx, { filter: { partyId: at.partyId }, limit: 50 }));
    expect(all.items.map((o) => o.id).toSorted()).toEqual([own, theirs].toSorted());
  });

  // e2e-2's finding: same-day documents came back in id order, so random, and one just made could sit on page 2. Each
  // list pages by (date, made at, id), newest first; the page key keeps PostgreSQL's microseconds, so none is skipped.
  it('lists the same day’s orders newest first, across pages', async () => {
    const at = await setup();
    const made: string[] = [];
    for (let n = 0; n < 3; n += 1) {
      made.push((await run((ctx) => addOrder(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [line(at.itemId)] }))).id);
    }
    const first = await run((ctx) => listOrdersPage(ctx, { filter: { partyId: at.partyId }, limit: 2 }));
    const rest = await run((ctx) => listOrdersPage(ctx, { filter: { partyId: at.partyId }, limit: 2, after: first.next ?? '' }));
    expect([...first.items, ...rest.items].map((o) => o.id)).toEqual(made.toReversed());
    expect(rest.next).toBeNull();
  });

  // RAD-124's counter: an item's selling rate for a party on a date, from the list and rates an order would store, or
  // none; with no party named, the default list's. The default is set on the request, so no other file's setting counts.
  it('answers the counter an item’s selling rate for a party, or from the default list, as an order would store it', async () => {
    const at = await setup();
    const offList = (await setup()).itemId;
    const price = (itemId: string, partyId: string | undefined, fallback: string | null = null) => run((ctx) =>
      salePrice({ ...ctx, settings: new Settings([{ key: 'sales.default_price_list', value: fallback }]) }, { itemId, partyId, on: DATE }));
    const listed = await price(at.itemId, at.partyId);
    expect([listed.rate, listed.taxInclusive, listed.priceListId === null, listed.versionId === null]).toEqual(['61250.000000', false, false, false]);
    const none = { versionId: null, rate: null, taxInclusive: null };
    expect(await price(offList, at.partyId)).toEqual({ priceListId: listed.priceListId, ...none });
    expect(await price(at.itemId, undefined)).toEqual({ priceListId: null, ...none });
    expect(await price(at.itemId, undefined, listed.priceListId)).toEqual(listed);
  });
  it('finds quotes by number or party name, within a date range and the person’s scope (RAD-208)', async () => {
    const at = await setup();
    const mine = person(['sales:read', 'sales:write']);
    const make = (date: string, as: Principal = staff) => run((ctx) => addQuote(ctx, { partyId: at.partyId, businessDate: date, validUntil: null,
      notes: null, lines: [line(at.itemId)] }), as);
    const { id: older } = await make('2026-11-01');
    const { id: newer } = await make(DATE);
    const { id: theirs } = await make(DATE, mine);
    const sentNumber = (await run((ctx) => sendQuoteNow(ctx, { id: newer }))).number;
    const find = async (filter: Record<string, unknown>, as: Principal = staff) =>
      (await run((ctx) => listQuotesPage(ctx, { filter: { partyId: at.partyId, ...filter }, limit: 50 }), as)).items.map((q) => q.id).toSorted();
    const party = (await run((ctx) => getQuoteById(ctx, { id: newer }))).partyName;
    // A party's name finds its drafts, which have no number yet; a number finds only its own quote; nothing matching finds none.
    expect(await find({ search: party.toLowerCase() })).toEqual([older, newer, theirs].toSorted());
    expect(await find({ search: sentNumber })).toEqual([newer]);
    expect(await find({ search: 'no such thing' })).toEqual([]);
    // The date range is both ends included, either end optional.
    expect(await find({ dates: { from: '2026-11-10' } })).toEqual([newer, theirs].toSorted());
    expect(await find({ dates: { to: '2026-11-01' } })).toEqual([older]);
    // Someone who works only their own finds only their own.
    expect(await find({ search: party }, mine)).toEqual([theirs]);
    // Orders take the same filter: the order this quote became is found by its party's name, and by a range holding its date.
    const { orderId } = await run((ctx) => acceptQuoteNow(ctx, { id: newer, businessDate: DATE }));
    const orders = async (filter: Record<string, unknown>) =>
      (await run((ctx) => listOrdersPage(ctx, { filter: { partyId: at.partyId, ...filter }, limit: 50 }))).items.map((o) => o.id);
    expect([await orders({ search: party }), await orders({ dates: { from: DATE, to: DATE } }), await orders({ dates: { to: '2026-11-01' } })])
      .toEqual([[orderId], [orderId], []]);
  });
});
