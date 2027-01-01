// RAD-116 (for ui-2's RAD-126) on a real PostgreSQL 16, as the app login: receipts, payments and refunds as a list and
// one by one, under payments:read. The list is newest first, a page at a time, filtered by party, kind and status; one
// payment answers what it's applied to (its live allocations) and what's left of it. Each test uses a party of its own.
import { randomUUID } from 'node:crypto';
import { cancelPayment, cashLimitSpec, getPaymentById, listPaymentsPage, openFinancialYear, receiptTotals, recordPayment } from '@radcore/lib-accounts';
import { getPaymentContract, listPaymentsContract } from '@radcore/lib-accounts/contract';
import { testSettings } from '@radcore/test-helpers';
import { moneyString, requestFor } from '@radcore/lib-common';
import { AppError, decideApproval, loadConfig, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import accountRoutes from '../apps/api/src/routes/accounts.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const READ = { readOnly: true, isolation: 'read committed' } as const;
const CLERK: Principal = { kind: 'user', userId: randomUUID(), permissions: ['payments:write'] };
const READER: Principal = { kind: 'user', userId: randomUUID(), permissions: ['payments:read'] };
const DAY = '2026-11-10';
const m = (s: string) => moneyString().parse(s);

describe.skipIf(!url || !superUrl)('reading receipts, payments and refunds', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const write = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, CLERK, randomUUID(), fn);
  const read = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, READ, READER, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const bank = async () => (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'bank'")).rows[0]?.id ?? '';
  const party = async () => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const { rows } = await c.query<{ id: string }>("insert into radcore.parties (name, customer, supplier, state_code) values ($1, true, true, '27') returning id",
        [`Test party ${randomUUID()}`]);
      await c.query('commit');
      return rows[0]?.id ?? '';
    } finally {
      c.release();
    }
  };

  beforeAll(async () => {
    await write((ctx) => openFinancialYear(ctx, DAY));
  });

  it('lists a party’s receipts, payments and refunds newest first, a page at a time, by kind and status', async () => {
    const [p, account] = [await party(), await bank()];
    const receipt = await write((ctx) => recordPayment(ctx, { kind: 'receipt', partyId: p, businessDate: '2026-11-08', amount: m('5000.00'),
      accountId: account, reference: 'UTR123456' }));
    const paid = await write((ctx) => recordPayment(ctx, { kind: 'payment', partyId: p, businessDate: DAY, amount: m('700.00'), accountId: account }));
    const refund = await write((ctx) => recordPayment(ctx, { kind: 'refund', partyId: p, businessDate: DAY, amount: m('300.00'), accountId: account,
      refundOf: receipt.id }));
    const page = (filter: { kind?: 'receipt' | 'payment' | 'refund' }, after?: string) =>
      read((ctx) => listPaymentsPage(ctx, { filter: { partyId: p, ...filter }, limit: 2, ...(after === undefined ? {} : { after }) }));
    // The same day's newest first, by the moment each was recorded.
    const first = await page({});
    expect(first.items.map((i) => i.id)).toEqual([refund.id, paid.id]);
    const second = await page({}, first.next ?? '');
    expect([second.items.map((i) => i.id), second.next]).toEqual([[receipt.id], null]);
    const [r] = (await page({ kind: 'receipt' })).items;
    expect(r).toMatchObject({ kind: 'receipt', status: 'posted', number: expect.stringMatching(/^RV\//) as unknown, amount: '5000.00', tds: '0.00',
      accountId: account, reference: 'UTR123456', refundOf: null, credit: null });
    expect((await page({ kind: 'refund' })).items.map((i) => i.refundOf)).toEqual([receipt.id]);
    // What's left to apply (RAD-229): a posted receipt's and payment's, and none for a refund.
    expect([r?.left, (await page({ kind: 'payment' })).items[0]?.left, (await page({ kind: 'refund' })).items[0]?.left]).toEqual(['4700.00', '700.00', null]);
    expect((await read((ctx) => listPaymentsPage(ctx, { filter: { partyId: p, status: 'draft' }, limit: 10 }))).items).toEqual([]);
  });

  // RAD-211: the dashboard's receipts are the list's posted receipts for the same dates: a cancelled one, a refund and a
  // payment out, and a receipt dated outside, don't count; the 30th and the 1st fall in their own months.
  it('totals the posted receipts by month as the list shows them', async () => {
    const [p, account] = [await party(), await bank()];
    const day = (businessDate: string, kind: 'receipt' | 'payment', amount: string) => write((ctx) => recordPayment(ctx, { kind, partyId: p, businessDate, amount: m(amount), accountId: account }));
    const first = await day('2026-11-30', 'receipt', '1000.00');
    await day('2026-12-01', 'receipt', '250.50');
    await day('2026-12-01', 'payment', '99.00');
    const back = await write((ctx) => recordPayment(ctx, { kind: 'refund', partyId: p, businessDate: '2026-12-01', amount: m('10.00'), accountId: account, refundOf: first.id }));
    // A refund is money paid out, so none of it is left (RAD-278).
    expect((await read((ctx) => getPaymentById(ctx, { id: back.id }))).left).toBe('0.00');
    const bounced = await day('2026-12-01', 'receipt', '700.00');
    await write((ctx) => cancelPayment(ctx, { id: bounced.id, businessDate: '2026-12-01', reason: 'Cheque bounced' }));
    // A cancelled receipt has nothing left (RAD-278 D-085).
    expect((await read((ctx) => getPaymentById(ctx, { id: bounced.id }))).left).toBe('0.00');
    await day('2026-10-31', 'receipt', '5.00');
    const dates = { from: '2026-11-30', to: '2026-12-31' };
    const listed = new Map<string, { count: number; cents: number }>();
    for (let next: string | undefined; ;) {
      const page = await read((ctx) => listPaymentsPage(ctx, { filter: { kind: 'receipt', status: 'posted' }, limit: 100, ...(next === undefined ? {} : { after: next }) }));
      for (const r of page.items.filter((i) => i.businessDate >= dates.from && i.businessDate <= dates.to)) {
        const at = listed.get(r.businessDate.slice(0, 7)) ?? { count: 0, cents: 0 };
        listed.set(r.businessDate.slice(0, 7), { count: at.count + 1, cents: at.cents + Math.round(Number(r.amount) * 100) });
      }
      if (page.next === null) break;
      next = page.next;
    }
    const got = await read((ctx) => receiptTotals(ctx, { dates }));
    expect(got.months.map((x) => [x.month, x.count, Math.round(Number(x.total) * 100)])).toEqual([...listed].toSorted(([x], [y]) => x.localeCompare(y)).map(([k, v]) => [k, v.count, v.cents]));
    expect(got.months.map((x) => x.month)).toEqual(['2026-11', '2026-12']);
    expect(Number(got.months[1]?.total) - 250.5).toBeGreaterThanOrEqual(0);
    expect([got.count, got.total]).toEqual([got.months.reduce((n, x) => n + x.count, 0), got.months.reduce((n, x) => n + Number(x.total), 0).toFixed(2)]);
  });

  // RAD-259: the list's search box finds a number or a party's name over the whole list, and never a phone, email or GSTIN.
  it('searches by number, party’s name and date, past the first page, and never by phone, email or GSTIN', async () => {
    const [p, account, mark] = [await party(), await bank(), randomUUID()];
    const hidden = { phone: '+919812345670', email: `${mark}@example.test`, gstin: '27ABCCE1234F1Z5' };
    await su.query("select set_config('app.principal', 'system:test', false)");
    await su.query('update radcore.parties set name = $2, phone = $3, email = $4, gstin = $5 where id = $1', [p, `Sought ${mark}`, hidden.phone, hidden.email, hidden.gstin]);
    const mine: string[] = [];
    for (const amount of ['1.00', '2.00', '3.00']) {
      mine.push((await write((ctx) => recordPayment(ctx, { kind: 'receipt', partyId: p, businessDate: '2026-11-02', amount: m(amount), accountId: account }))).id);
    }
    const search = async (filter: { search?: string; dates?: { from?: string; to?: string } }) => {
      const found: string[] = [];
      for (let next: string | undefined; ;) {
        const page = await read((ctx) => listPaymentsPage(ctx, listPaymentsContract.input.parse({ filter, limit: 1, ...(next === undefined ? {} : { after: next }) })));
        found.push(...page.items.map((i) => i.id));
        if (page.next === null) return found;
        next = page.next;
      }
    };
    expect(await search({ search: mark })).toEqual(mine.toReversed());
    const { number } = await read((ctx) => getPaymentById(ctx, { id: mine[0]! }));
    expect(await search({ search: number! })).toContain(mine[0]);
    expect(await search({ search: mark, dates: { to: '2026-11-01' } })).toEqual([]);
    for (const text of Object.values(hidden).filter((v) => v !== hidden.email)) expect(await search({ search: text })).toEqual([]);
    expect(await search({ search: '@example.test' })).toEqual([]);
  });

  it('answers one payment with its live allocations, its refunds and what’s left of it; another id is not_found', async () => {
    const [p, account] = [await party(), await bank()];
    const receipt = await write((ctx) => recordPayment(ctx, { kind: 'receipt', partyId: p, businessDate: DAY, amount: m('5000.00'),
      accountId: account, narration: 'Advance for two scooters' }));
    await write((ctx) => recordPayment(ctx, { kind: 'refund', partyId: p, businessDate: DAY, amount: m('500.00'), accountId: account,
      refundOf: receipt.id }));
    // Two allocations, one of them reversed, made in the database directly against a document of the test's own (the
    // allocation rules are allocations.test.ts's; triggers off for this seed alone).
    const [kept, undone] = [randomUUID(), randomUUID()];
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      await c.query("set local session_replication_role = 'replica'");
      await c.query(`insert into radcore.payment_allocations (id, payment_id, document_table, document_id, direction, amount, business_date)
        values ($1, $3, 'invoices', gen_random_uuid(), 'apply', 1200, '2026-11-10'), ($2, $3, 'invoices', gen_random_uuid(), 'apply', 800, '2026-11-10')`,
      [kept, undone, receipt.id]);
      await c.query(`insert into radcore.payment_allocations (payment_id, document_table, document_id, direction, amount, reverses_id, business_date)
        select payment_id, document_table, document_id, 'reverse', amount, id, '2026-11-10' from radcore.payment_allocations where id = $1`, [undone]);
      await c.query('commit');
    } finally {
      c.release();
    }
    const one = await read((ctx) => getPaymentById(ctx, { id: receipt.id }));
    expect([one.narration, one.allocations.map((a) => [a.id, a.amount]), one.allocated, one.refunded, one.left])
      .toEqual(['Advance for two scooters', [[kept, '1200.00']], '1200.00', '500.00', '3300.00']);
    // The list works it out the same, the reversed allocation given back (RAD-229).
    const listed = await read((ctx) => listPaymentsPage(ctx, { filter: { partyId: p, kind: 'receipt' }, limit: 10 }));
    expect(listed.items.map((i) => i.left)).toEqual(['3300.00']);
    expect(await code(read((ctx) => getPaymentById(ctx, { id: randomUUID() })))).toBe('not_found');
  });

  // e2e-3 on #719: a refused cash receipt stays a draft, so only the request tells it from one still waiting.
  it('says over the real handler, to a cashier without payments:approve, which drafts still wait for an owner', async () => {
    const [p, cash] = [await party(), (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'cash'")).rows[0]?.id ?? ''];
    const ownerId = (await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Owner', 'owner' from p returning id`, [`${randomUUID()}@example.test`])).rows[0]?.id ?? '';
    const owner: Principal = { kind: 'user', userId: ownerId, permissions: ['payments:approve'] };
    const held = () => write((ctx) => recordPayment(ctx, { kind: 'receipt', partyId: p, businessDate: DAY, amount: m('200000.00'), accountId: cash }));
    const [pending, refused, approved] = [await held(), await held(), await held()];
    const decide = async (id: string, decision: 'approve' | 'reject') => {
      const [request] = (await su.query<{ id: string; version_digest: string }>(
        "select id, version_digest from radcore.approvals where kind = 'cash-limit' and record_id = $1", [id])).rows;
      await runInTransaction(db, WRITE, owner, randomUUID(), (ctx) => decideApproval(ctx, cashLimitSpec, request?.id ?? '',
        decision === 'approve' ? { decision, versionHash: request?.version_digest ?? '' } : { decision, reason: 'Take it by bank' }));
    };
    await decide(refused.id, 'reject');
    await decide(approved.id, 'approve');
    const cfg = loadConfig(testSettings(), 'api');
    const server = await listen(createApp(cfg, { info: vi.fn(), error: vi.fn() }, { db, authenticate: async () => READER, routes: accountRoutes }),
      0, '127.0.0.1');
    try {
      const call = async <T>(sent: { path: string }) => (await (await fetch(`http://127.0.0.1:${String(server.port)}${sent.path}`,
        { headers: { origin: cfg.publicOrigin, 'sec-fetch-site': 'same-origin' } })).json()) as T;
      type Seen = { id: string; status: string; awaitingApproval: boolean };
      const { items } = await call<{ items: Seen[] }>(requestFor(listPaymentsContract, { filter: { partyId: p }, limit: 10 }));
      expect(Object.fromEntries(items.map((i) => [i.id, [i.status, i.awaitingApproval]])))
        .toEqual({ [pending.id]: ['draft', true], [refused.id]: ['draft', false], [approved.id]: ['posted', false] });
      const each = await Promise.all([pending, refused, approved].map(({ id }) => call<Seen>(requestFor(getPaymentContract, { id }))));
      expect(each.map((one) => one.awaitingApproval)).toEqual([true, false, false]);
    } finally {
      await server.stop();
    }
  });

  // e2e-playwright on #369: over the real handler, a list and a get answer 200 with recordedAt as an ISO moment, so the
  // contract's output check passes (it answered 500 while recordedAt was the column's own text).
  it('answers GET /payments and GET /payments/:id over the real handler, recordedAt an ISO moment', async () => {
    const [p, account] = [await party(), await bank()];
    const { id } = await write((ctx) => recordPayment(ctx, { kind: 'receipt', partyId: p, businessDate: DAY, amount: m('1200.00'), accountId: account }));
    const cfg = loadConfig(testSettings(), 'api');
    const server = await listen(createApp(cfg, { info: vi.fn(), error: vi.fn() }, { db, authenticate: async () => READER, routes: accountRoutes }),
      0, '127.0.0.1');
    try {
      const call = async (sent: { method: string; path: string }) => {
        const res = await fetch(`http://127.0.0.1:${String(server.port)}${sent.path}`, { method: sent.method,
          headers: { origin: cfg.publicOrigin, 'sec-fetch-site': 'same-origin' } });
        return { status: res.status, body: (await res.json()) as { items?: { id: string; recordedAt: string }[]; recordedAt?: string } };
      };
      const list = await call(requestFor(listPaymentsContract, { filter: { partyId: p }, limit: 10 }));
      const one = await call(requestFor(getPaymentContract, { id }));
      expect([list.status, list.body.items?.map((i) => i.id), one.status]).toEqual([200, [id], 200]);
      expect([list.body.items?.[0]?.recordedAt, one.body.recordedAt]).toEqual([expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
        expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/)]);
    } finally {
      await server.stop();
    }
  });
});
