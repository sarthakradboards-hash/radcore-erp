// RAD-167 (M5-18; ADR-009 §14; the architect on RAD-167) on PostgreSQL 16: a difference's reason, a day marked
// reconciled and a week signed. In a database of its own; each test has a week to itself, as they run shuffled.
import { randomUUID } from 'node:crypto';
import { dayByDate, daysPage, figuresPage, giveReasons, markReconciled, openFinancialYear, postManual, signWeek } from '@radcore/lib-accounts';
import { signWeekContract } from '@radcore/lib-accounts/contract';
import { addDays, formatDate, type Money } from '@radcore/lib-common';
import { AppError, type Principal } from '@radcore/lib-platform';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareHarness, type DayFiles } from './compare-harness.ts';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));

/** A day's exports: with a sale RadCore doesn't have, or with nothing. */
const files = (date: string, sale = true): DayFiles => {
  const d = date.split('-').reverse().join('-');
  return {
    sales: `Type,Date,Number,Party,Taxable,CGST,SGST,IGST,Cess,Round Off${sale ? `\nSale,${d},V-1,Asha,100,0,0,0,0,0` : ''}`,
    purchases: 'Type,Date,Number,Party,Taxable,CGST,SGST,IGST,Cess', daybook: 'Type,Date,Number,Party,Account,Amount',
    parties: 'Party,Receivable,Payable', balances: 'Account,Balance', stock: 'Item,Quantity,Value',
  };
};

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the sign-off tests must run, not skip');
});

describe.skipIf(!adminUrl)('the parallel month’s sign-off', { timeout: 120_000 }, () => {
  const own: { pool?: pg.Pool; su?: pg.Pool; drop?: () => Promise<void>; h?: ReturnType<typeof compareHarness>; ids?: string[] } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('made in beforeAll');
    return x;
  };
  const person = (i: number, permissions: string[]): Principal & { kind: 'user' } => ({ kind: 'user', userId: made(own.ids?.[i]), permissions });
  const accounts = () => person(0, ['migration:write', 'reports:read', 'cost:read']);
  const owner = () => person(1, ['migration:approve', 'reports:read', 'cost:read']);
  const h = () => made(own.h);
  const day = (date: string) => h().run((ctx) => dayByDate(ctx, { date }));
  const rows = (date: string) => h().run(async (ctx) => (await figuresPage(ctx, { date, filter: {}, limit: 100 })).items);
  const differing = async (date: string) => (await rows(date)).filter((r) => r.needsReason).map((r) => r.id);
  const reason = (date: string, rowIds: string[], text = 'Typed twice in Vyapar') =>
    h().run((ctx) => giveReasons(ctx, { date, rowIds, reason: text }));
  const mark = (date: string, as: Principal = accounts()) => h().run((ctx) => markReconciled(ctx, { date }), as);
  const sign = (weekStart: string, as: Principal = owner()) => h().run((ctx) => signWeek(ctx, { weekStart }), as);
  /** A compared day with every difference explained. */
  const explained = async (date: string) => {
    await h().compare(date, files(date));
    await reason(date, await differing(date));
  };

  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.drop = fresh.drop;
    const su = own.su;
    own.ids = [];
    for (const [email, role] of [['accounts@example.com', 'accounts'], ['owner@example.com', 'owner']]) {
      own.ids.push(made((await su.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
        insert into radcore.users (email, display_name, role) select $1, $2, $2 from p returning id`, [email, role])).rows[0]).id);
    }
    await su.query(`with p as (select set_config('app.principal', 'system:test', true)) insert into radcore.company (legal_name, gstin,
      address_line1, city, pincode) select 'Made-up Scooters', '27AAPFU0939F1ZV', '1 MG Road', 'Pune', '411001' from p`);
    own.h = compareHarness(own.pool, su, accounts);
    await h().run((ctx) => openFinancialYear(ctx, '2026-06-01'));
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  it('marks a day only once every difference has a reason, and comparing again clears the mark and keeps the reasons', async () => {
    const date = '2026-06-01';
    await h().compare(date, files(date));
    const ids = await differing(date);
    const none = (await rows(date)).find((r) => !r.needsReason)?.id ?? '';
    expect(await code(mark(date))).toBe('reasons_missing');
    expect([await code(reason(date, [randomUUID()])), await code(reason(date, [...ids, none]))]).toEqual(['rows_changed', 'rows_changed']);
    expect((await day(date)).unexplained).toBe(ids.length);
    await reason(date, ids);
    const before = await day(date);
    await mark(date);
    const marked = await day(date);
    expect(marked).toMatchObject({ unexplained: 0, comparedAt: before.comparedAt, reconciledBy: { displayName: 'accounts' }, signedBy: null });
    expect(marked.reconciledAt).not.toBeNull();
    expect(await code(mark(date))).toBe('wrong_status');
    // A reason can still be changed once marked.
    await reason(date, ids.slice(0, 1), 'Entered on the next day');
    await h().compare(date, files(date));
    expect(await day(date)).toMatchObject({ reconciledAt: null, reconciledBy: null, unexplained: 0 });
    expect((await rows(date)).filter((r) => r.reason === 'Entered on the next day')).toHaveLength(1);
  });

  it('leaves a marked day alone when its compare job runs again', async () => {
    const date = '2026-07-06';
    const input = await h().queue(date, files(date));
    await h().job(input);
    await reason(date, await differing(date));
    await mark(date);
    const was = [await day(date), await rows(date)];
    await h().job(input);
    expect([await day(date), await rows(date)]).toEqual(was);
  });

  it('keeps the rows, reasons and compare time of a day whose next upload is refused', async () => {
    const date = '2026-06-08';
    await explained(date);
    const [was, at] = [await rows(date), (await day(date)).comparedAt];
    await mark(date);
    const wrong = { ...files(date), daybook: 'Type,Date,Number,Party,Account,Amount\nPayment In,01-01-2026,,Asha,Cash,1' };
    await h().compare(date, wrong);
    expect(await day(date)).toMatchObject({ status: 'refused', comparedAt: at, reconciledAt: null, problems: [{ file: 'daybook' }] });
    expect(await rows(date)).toEqual(was);
    const listed = await h().run((ctx) => daysPage(ctx, { filter: { from: date, to: date }, limit: 1 }));
    expect(listed.items[0]).toMatchObject({ status: 'refused', comparedAt: at });
    expect([await code(reason(date, await differing(date))), await code(mark(date))]).toEqual(['wrong_status', 'wrong_status']);
    await h().compare(date, files(date));
    expect((await rows(date)).filter((r) => r.needsReason).map((r) => r.reason)).toEqual(was.filter((r) => r.needsReason).map((r) => r.reason));
  });

  it('signs a week once every day with entries or a compare is marked, and nothing undoes it', async () => {
    const [monday, booked, off] = ['2026-06-15', '2026-06-17', '2026-06-21'];
    expect(await code(sign(monday))).toBe('nothing_to_sign');
    await explained(monday);
    const account = async (key: string) => (await made(own.su).query<{ id: string }>('select id from radcore.accounts where system_key = $1', [key])).rows[0]?.id ?? '';
    const [dr, cr] = [await account('round_off'), await account('bank')];
    await h().run((ctx) => postManual(ctx, { businessDate: booked, reason: 'Made-up charge',
      lines: [{ accountId: dr, debit: '1.00' as Money }, { accountId: cr, credit: '1.00' as Money }] }), owner());
    const owed = await sign(monday).then(() => '', (e: unknown) => (e instanceof AppError ? `${e.code}: ${e.message}` : String(e)));
    expect(owed).toBe(`days_not_reconciled: Compare and mark these days first: ${formatDate(monday)}, ${formatDate(booked)}`);
    await mark(monday);
    await h().compare(booked, files(booked, false));
    // The charge moved the bank, which the day's export doesn't name.
    await reason(booked, await differing(booked));
    await mark(booked);
    const compared = (await day(monday)).comparedAt;
    // The weekly off (no entry, no compare) holds nothing up.
    expect(await sign(monday)).toEqual({ signed: [monday, booked] });
    expect(await day(monday)).toMatchObject({ comparedAt: compared, signedBy: { displayName: 'owner' } });
    const list = await h().run((ctx) => daysPage(ctx, { filter: { from: monday, to: off }, limit: 10 }));
    expect(list.items.map((d) => [d.date, d.reconciledBy?.displayName, d.signedBy?.displayName]))
      .toEqual([[booked, 'accounts', 'owner'], [monday, 'accounts', 'owner']]);
    expect(await code(h().queue(monday, files(monday)))).toBe('wrong_status');
    expect([await code(reason(monday, await differing(monday))), await code(sign(monday))]).toEqual(['wrong_status', 'nothing_to_sign']);
  });

  it('signs no week before its Sunday is past, and takes only a Monday', async () => {
    expect(await code(sign('2030-01-07'))).toBe('week_not_over');
    expect(signWeekContract.input.safeParse({ weekStart: '2026-06-16' }).success).toBe(false);
    expect(addDays('2026-06-15', 6)).toBe('2026-06-21');
  });

  it('asks for cost:read to explain, mark or sign', async () => {
    const date = '2026-06-22';
    await h().compare(date, files(date));
    const blind = { ...accounts(), permissions: ['migration:write', 'reports:read'] };
    const ids = await differing(date);
    expect([await code(h().run((ctx) => giveReasons(ctx, { date, rowIds: ids, reason: 'x' }), blind)), await code(mark(date, blind)),
      await code(sign(date, { ...owner(), permissions: ['migration:approve'] }))]).toEqual(['cost_read_needed', 'cost_read_needed', 'cost_read_needed']);
  });

  it('lets a mark and a compare made at once end with an unmarked day', async () => {
    const date = '2026-06-29';
    await explained(date);
    const [marking] = await Promise.all([code(mark(date)), h().queue(date, files(date))]);
    expect(['ok', 'wrong_status']).toContain(marking);
    expect(await day(date)).toMatchObject({ status: 'queued', reconciledAt: null });
  });
});
