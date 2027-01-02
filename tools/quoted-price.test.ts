// RAD-278 (D-075): a line from a quote still valid is judged against the lower of the list price on the order's date and on the
// quote's day, so a later price rise asks for no approval. A quote's day is its date, or the day it was entered if later.
import { randomUUID } from 'node:crypto';
import { percentString, unitPriceString } from '@radcore/lib-common';
import { AppError, loadConfig } from '@radcore/lib-platform';
import { acceptQuoteNow, addQuote, changeOrder, changeQuote, confirmOrderNow, sendQuoteNow } from '@radcore/lib-sales';
import { testSettings } from '@radcore/test-helpers';
import { describe, expect, it } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import salesRoutes from '../apps/api/src/routes/sales.ts';
import { url, superUrl, DATE, HIGH, q, approvalWorld } from './approval-world.ts';

// The list: 50.00 from DATE (the quote's day), changed on RAISED; the order is dated ORDERED.
const RAISED = '2026-11-20';
const ORDERED = '2026-11-25';

describe.skipIf(!url || !superUrl)('a quoted price is honoured', () => {
  const { db, su, run, setup } = approvalWorld('quoted-price');
  type At = Awaited<ReturnType<typeof setup>>;
  /** As the superuser with triggers off: what no one can write, a version in force from a past day and an earlier entry day. */
  const rewrite = async (statements: [string, unknown[]][]) => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query('set local session_replication_role = replica');
      for (const [text, values] of statements) await c.query(text, values);
      await c.query('commit');
    } finally {
      c.release();
    }
  };
  const listOf = async (partyId: string) => (await su.query<{ id: string }>('select price_list_id as id from radcore.party_price_lists where party_id = $1',
    [partyId])).rows[0]?.id;
  /** A new version of the party's list, in force from RAISED, as price-list-fixture.ts writes one. */
  const listNow = async (at: At, rate: string) => {
    // Read first: the superuser pool has one connection.
    const list = await listOf(at.partyId);
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      const { rows: [v] } = await c.query<{ id: string }>('insert into radcore.price_list_versions (price_list_id, tax_inclusive) values ($1, false) returning id',
        [list]);
      await c.query('insert into radcore.price_list_rates (version_id, item_id, rate) values ($1, $2, $3)', [v?.id, at.itemId, rate]);
      // One version is in force at a time: the old one gives way, as approving does.
      await c.query("update radcore.price_list_versions set status = 'superseded', superseded_from = $2 where price_list_id = $1 and status = 'approved'",
        [list, RAISED]);
      await c.query("update radcore.price_list_versions set status = 'approved', in_force_from = $2 where id = $1", [v?.id, RAISED]);
      await c.query('commit');
    } finally {
      c.release();
    }
  };
  const line = (at: At, qty = '2', rate = '50') => ({ itemId: at.itemId, qty: q(qty), rate: unitPriceString().parse(rate),
    discountPercent: percentString({ max: '100' }).parse('0') });
  /** The quote and its lines entered on DATE. */
  const backdate = (id: string) => rewrite([['update radcore.sales_quotes set created_at = $2 where id = $1', [id, `${DATE}T12:00:00+05:30`]],
    ['update radcore.sales_quote_lines set created_at = $2 where quote_id = $1', [id, `${DATE}T12:00:00+05:30`]]]);
  /** A quote dated and entered on DATE (`entered: false`: entered today), accepted into an order dated ORDERED. */
  const quoted = async (at: At, o: { validUntil?: string | null; rate?: string; entered?: boolean } = {}) => {
    const { id } = await run((ctx) => addQuote(ctx, { partyId: at.partyId, businessDate: DATE, validUntil: o.validUntil ?? null, notes: null,
      lines: [line(at, '2', o.rate)] }), at.maker);
    if (o.entered !== false) await backdate(id);
    await run((ctx) => sendQuoteNow(ctx, { id }), at.maker);
    return id;
  };
  const accept = async (at: At, quoteId: string) => (await run((ctx) => acceptQuoteNow(ctx, { id: quoteId, businessDate: ORDERED }), at.maker)).orderId;
  const ordered = async (at: At, o: Parameters<typeof quoted>[1] = {}, raisedTo = '60') => {
    const quoteId = await quoted(at, o);
    await listNow(at, raisedTo);
    return accept(at, quoteId);
  };
  const change = (at: At, id: string, lines: ReturnType<typeof line>[], partyId = at.partyId) =>
    run((ctx) => changeOrder(ctx, { id, partyId, businessDate: ORDERED, notes: null, lines }), at.maker);
  const confirm = (at: At, id: string) => run((ctx) => confirmOrderNow(ctx, { id }), at.maker).then(() => 'ok',
    (e: unknown) => (e instanceof AppError ? (e.issues ?? []).map((i) => i.code).join(',') || e.code : String(e)));

  it('confirms at the quoted price after the list is raised, with and without a valid-until date', async () => {
    for (const validUntil of [null, '2099-01-01']) {
      const a = await setup(HIGH);
      expect(await confirm(a, await ordered(a, { validUntil }))).toBe('ok');
    }
  });

  it('asks once the quote has run out, and gains nothing from a back-dated quote', async () => {
    const a = await setup(HIGH);
    expect(await confirm(a, await ordered(a, { validUntil: RAISED }))).toBe('over_discount');
    const b = await setup(HIGH);
    // Dated DATE but entered today, so its day's list price is the raised one.
    expect(await confirm(b, await ordered(b, { entered: false }))).toBe('over_discount');
  });

  it('gains nothing from an old draft rewritten after the price rise', async () => {
    const a = await setup(HIGH);
    const head = { partyId: a.partyId, businessDate: DATE, validUntil: null, notes: null };
    const { id } = await run((ctx) => addQuote(ctx, { ...head, lines: [line(a)] }), a.maker);
    await backdate(id);
    await listNow(a, '60');
    await run((ctx) => changeQuote(ctx, { id, ...head, lines: [line(a)] }), a.maker);
    await run((ctx) => sendQuoteNow(ctx, { id }), a.maker);
    expect(await confirm(a, await accept(a, id))).toBe('over_discount');
  });

  it('asks for a lower price, a larger quantity or a second line, and not for a smaller quantity', async () => {
    for (const [lines, said] of [[[['2', '49']], 'over_discount'], [[['3', '50']], 'over_discount'], [[['1', '50']], 'ok'],
      [[['2', '50'], ['2', '50']], 'over_discount']] as const) {
      const a = await setup(HIGH);
      const id = await ordered(a);
      await change(a, id, lines.map(([qty, rate]) => line(a, qty, rate)));
      expect(await confirm(a, id)).toBe(said);
    }
  });

  it('changes an order made from a quote through the API', async () => {
    const a = await setup(HIGH);
    const id = await ordered(a);
    const config = loadConfig(testSettings(), 'api');
    const app = createApp(config, { info: () => undefined, error: () => undefined }, { db, authenticate: async () => a.maker, routes: salesRoutes });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}/sales/orders/${id}`, { method: 'PUT',
        body: JSON.stringify({ partyId: a.partyId, businessDate: ORDERED, notes: null, lines: [line(a, '1')] }),
        headers: { 'content-type': 'application/json', origin: config.publicOrigin, 'sec-fetch-site': 'same-origin', 'idempotency-key': randomUUID() } });
      expect([res.status, await res.json()]).toEqual([200, {}]);
    } finally {
      await server.stop();
    }
    expect(await confirm(a, id)).toBe('ok');
  });

  it('judges every line on the order\'s date once the customer changes', async () => {
    const a = await setup(HIGH);
    const b = await setup(HIGH);
    const id = await ordered(a);
    // The other customer buys from the same list, so only the customer differs.
    await rewrite([['update radcore.party_price_lists set price_list_id = $2 where party_id = $1', [b.partyId, await listOf(a.partyId)]]]);
    await change(a, id, [line(a)], b.partyId);
    expect(await confirm(a, id)).toBe('over_discount');
  });

  it('takes today\'s list price when it is the lower one, and still asks below cost', async () => {
    const a = await setup(HIGH);
    const id = await ordered(a, {}, '40');
    const { rows: [stored] } = await su.query<{ rate: string }>('select list_rate::float::text as rate from radcore.sales_order_lines where order_id = $1', [id]);
    expect(stored?.rate).toBe('40');
    // Quoted at 20.00, under the cost of 30.00: the quote's price is honoured for the discount, not for the cost.
    const b = await setup(HIGH);
    await rewrite([['update radcore.price_list_rates set rate = 20 where item_id = $1', [b.itemId]]]);
    const quoteId = await quoted(b, { rate: '20' });
    await listNow(b, '60');
    const low = await accept(b, quoteId);
    expect(await confirm(b, low)).toBe('below_cost');
  });
});
