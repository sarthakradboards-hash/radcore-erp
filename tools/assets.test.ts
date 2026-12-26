// RAD-210 (O3) on a real PostgreSQL, as the app login: a maintenance plan makes its first visit once; ticking a visit done makes the
// next in the same save, counted from the day it was done; a done visit can't be reopened; a plan switched off makes no more; reading
// makes nothing. Each test makes its own people and assets, so the shuffled order doesn't matter; the date is faked (a Thursday).
import { randomBytes, randomUUID } from 'node:crypto';
import { roundMoney } from '@radcore/lib-common';
import { assetAdd, assetChange, assetList, moveOnBoard, myOpenTasks, planActive, planAdd, planList, tick } from '@radcore/lib-ops';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SETUP: Principal = { kind: 'system', name: 'test-setup', permissions: ['assets:setup', 'tasks:read', 'tasks:write'] };
const TODAY = '2026-01-15'; // a Thursday
const letters = () => [...randomBytes(8)].map((b) => String.fromCharCode(97 + (b % 26))).join('');

describe.skipIf(!url || !superUrl)('assets and maintenance', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  beforeAll(() => {
    vi.useFakeTimers({ now: new Date(`${TODAY}T06:00:00Z`), toFake: ['Date'] });
  });
  afterAll(async () => {
    vi.useRealTimers();
    await pool.end();
    await su.end();
  });
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, p, randomUUID(), fn);
  async function owner<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const { rows } = await c.query<T>(text, values);
      await c.query('commit');
      return rows;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }
  const person = async () => (await owner<{ id: string }>(
    `insert into radcore.users (email, display_name, role, status, password_hash) values ($1, $2, 'operations', 'active', 'test') returning id`,
    [`${letters()}@example.test`, `Ops ${letters()}`]))[0]?.id ?? '';
  const own = (userId: string): Principal => ({ kind: 'user', userId, permissions: ['tasks:read', 'tasks:write'], ownScope: ['tasks:read', 'tasks:write'] });
  const asset = (holder: string | null = null) => as(SETUP, (ctx) => assetAdd(ctx, { name: `Press ${letters()}`, serial: null, place: 'Bay 1', boughtOn: null, value: null, holder })).then((r) => r.id);
  const plan = (assetId: string, assignee: string, every: number, unit: 'days' | 'weeks' | 'months', startsOn = '2026-02-01') =>
    as(SETUP, (ctx) => planAdd(ctx, { id: assetId, title: `Service ${letters()}`, every, unit, assignee, startsOn })).then((r) => r.id);
  const visits = (planId: string) => owner<{ id: string; owner: string | null; due_on: string; status: string; done_note: string | null }>(
    'select id, owner, due_on::text, status, done_note from radcore.tasks where maintenance_id = $1 order by due_on', [planId]);
  const open = async (planId: string) => (await visits(planId)).filter((v) => v.status !== 'done');
  const setTime = (day: string) => vi.setSystemTime(new Date(`${day}T06:00:00Z`));

  it('makes the first visit when a plan is set, for its person, and reading makes none', async () => {
    const me = await person();
    const a = await asset();
    const p = await plan(a, me, 1, 'months');
    await as(SETUP, (ctx) => planList(ctx, { id: a }));
    await as(own(me), (ctx) => myOpenTasks(ctx));
    expect(await visits(p)).toEqual([expect.objectContaining({ owner: `user:${me}`, due_on: '2026-02-01', status: 'todo' })]);
  });

  it('ticking a visit done makes the next one from the day it was done, with the note kept, and only once', async () => {
    const me = await person();
    const a = await asset();
    const p = await plan(a, me, 1, 'months', '2026-01-12'); // three days late by TODAY
    const [first] = await open(p);
    await as(own(me), (ctx) => tick(ctx, { id: first?.id ?? '', note: 'Oiled the bearings' }));
    await as(own(me), (ctx) => tick(ctx, { id: first?.id ?? '' }));
    const all = await visits(p);
    expect(all.map((v) => [v.due_on, v.status, v.done_note])).toEqual([['2026-01-12', 'done', 'Oiled the bearings'], ['2026-02-15', 'todo', null]]);
    const { items } = await as(SETUP, (ctx) => planList(ctx, { id: a }));
    expect(items).toEqual([expect.objectContaining({ nextDue: '2026-02-15', overdue: false })]);
  });

  it('flags an overdue visit in the list and in My work', async () => {
    const me = await person();
    const a = await asset();
    const p = await plan(a, me, 7, 'days', '2026-01-10');
    expect((await as(SETUP, (ctx) => planList(ctx, { id: a }))).items[0]).toMatchObject({ nextDue: '2026-01-10', overdue: true });
    const { items } = await as(own(me), (ctx) => myOpenTasks(ctx));
    expect(items).toEqual([expect.objectContaining({ dueOn: '2026-01-10', overdue: true })]);
    expect(await open(p)).toHaveLength(1);
  });

  it('counts weeks and a short month from the day done, not the day due', async () => {
    const me = await person();
    const weekly = await plan(await asset(), me, 2, 'weeks', TODAY);
    const monthly = await plan(await asset(), me, 1, 'months', TODAY);
    setTime('2026-01-31');
    try {
      for (const p of [weekly, monthly]) {
        const [v] = await open(p);
        await as(own(me), (ctx) => tick(ctx, { id: v?.id ?? '' }));
      }
    } finally {
      setTime(TODAY);
    }
    expect((await open(weekly)).map((v) => v.due_on)).toEqual(['2026-02-14']);
    expect((await open(monthly)).map((v) => v.due_on)).toEqual(['2026-02-28']);
  });

  it('refuses to reopen a done visit, and a board move to done makes the next one', async () => {
    const me = await person();
    const p = await plan(await asset(), me, 10, 'days', TODAY);
    const [first] = await open(p);
    await as(own(me), (ctx) => moveOnBoard(ctx, { id: first?.id ?? '', status: 'done' }));
    expect((await open(p)).map((v) => v.due_on)).toEqual(['2026-01-25']);
    await expect(as(own(me), (ctx) => moveOnBoard(ctx, { id: first?.id ?? '', status: 'todo' }))).rejects.toMatchObject({ code: 'next_task_made' });
    expect((await visits(p)).filter((v) => v.status === 'done')).toHaveLength(1);
  });

  /** A switch-on in the middle of its work, on a real second connection: it holds the plan, and waits for `act` (a tick or a move
   * of the plan's open visit) to be blocked on it, read from pg_blocking_pids, never a sleep. Then it does what planActive's insert
   * does, which waits on the visit's row if `act` already took that. In the wrong lock order (task, then plan) the two deadlock (40P01);
   * in the right one `act` waits for the plan, the insert finds the visit untouched, and both finish. */
  async function overlap(p: string, act: () => Promise<unknown>) {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const { rows: [me] } = await c.query<{ pid: number }>('select pg_backend_pid() as pid');
      await c.query('select id from radcore.maintenance_plans where id = $1 for update', [p]);
      const acting = act();
      acting.catch(() => undefined);
      await expect.poll(async () => (await c.query('select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [me?.pid])).rowCount,
        { timeout: 10_000 }).toBe(1);
      await c.query("insert into radcore.tasks (title, maintenance_id, due_on) values ('Again', $1, '2026-02-01') on conflict do nothing", [p]);
      await c.query('commit');
      await acting;
    } finally {
      await c.query('rollback').catch(() => undefined);
      c.release();
    }
  }

  it('a tick and a plan switch-on overlapping take their locks in one order, so neither deadlocks', async () => {
    const me = await person();
    const p = await plan(await asset(), me, 1, 'months', '2026-01-20');
    const [first] = await open(p);
    await overlap(p, () => as(own(me), (ctx) => tick(ctx, { id: first?.id ?? '' })));
    expect((await visits(p)).map((v) => v.status)).toEqual(['done', 'todo']);
  });

  it('a board move to done and a plan switch-on overlapping take their locks in one order, so neither deadlocks', async () => {
    const me = await person();
    const p = await plan(await asset(), me, 1, 'months', '2026-01-20');
    const [first] = await open(p);
    await overlap(p, () => as(own(me), (ctx) => moveOnBoard(ctx, { id: first?.id ?? '', status: 'done' })));
    expect((await visits(p)).map((v) => v.status)).toEqual(['done', 'todo']);
  });

  it('keeps one open visit per plan in the database too', async () => {
    const me = await person();
    const p = await plan(await asset(), me, 1, 'days', TODAY);
    await expect(owner("insert into radcore.tasks (title, maintenance_id) values ('Again', $1)", [p])).rejects.toThrow(/ux_tasks_maintenance_open/);
  });

  it('makes nothing after a plan or its asset is switched off, and switching on makes a visit due today', async () => {
    const me = await person();
    const a = await asset();
    const p = await plan(a, me, 1, 'days', '2026-01-20');
    await as(SETUP, (ctx) => planActive(ctx, { id: p, active: false }));
    const [first] = await open(p);
    await as(own(me), (ctx) => tick(ctx, { id: first?.id ?? '' }));
    expect(await open(p)).toHaveLength(0);
    await as(SETUP, (ctx) => planActive(ctx, { id: p, active: true }));
    await as(SETUP, (ctx) => planActive(ctx, { id: p, active: true }));
    expect((await open(p)).map((v) => v.due_on)).toEqual([TODAY]);
    const [again] = await open(p);
    await as(SETUP, (ctx) => assetChange(ctx, { id: a, name: 'Retired', serial: null, place: null, boughtOn: null, value: null, holder: null, active: false }));
    await as(own(me), (ctx) => tick(ctx, { id: again?.id ?? '' }));
    expect(await open(p)).toHaveLength(0);
    await expect(as(SETUP, (ctx) => planActive(ctx, { id: p, active: true }))).rejects.toMatchObject({ code: 'asset_off' });
    await expect(as(SETUP, (ctx) => planAdd(ctx, { id: a, title: 'x', every: 1, unit: 'days', assignee: me, startsOn: TODAY }))).rejects.toMatchObject({ code: 'asset_off' });
  });

  it('makes the next visit unallocated when its person’s sign-in has gone off', async () => {
    const gone = await person();
    const p = await plan(await asset(), gone, 1, 'days', TODAY);
    await owner("update radcore.users set status = 'disabled', password_hash = null where id = $1", [gone]);
    const [first] = await open(p);
    await as(SETUP, (ctx) => tick(ctx, { id: first?.id ?? '' }));
    expect((await open(p)).map((v) => [v.owner, v.due_on])).toEqual([[null, '2026-01-16']]);
  });

  it('keeps the register: a holder’s name, the value, and no holder who has no account', async () => {
    const me = await person();
    const id = await as(SETUP, (ctx) => assetAdd(ctx, { name: 'Lathe', serial: 'SN-1', place: 'Shed', boughtOn: '2025-04-01', value: roundMoney('125000.50'), holder: me })).then((r) => r.id);
    expect((await as(SETUP, (ctx) => assetList(ctx))).items.find((i) => i.id === id)).toMatchObject(
      { name: 'Lathe', serial: 'SN-1', place: 'Shed', boughtOn: '2025-04-01', value: roundMoney('125000.50'), holder: me, active: true });
    await expect(as(SETUP, (ctx) => assetAdd(ctx, { name: 'x', serial: null, place: null, boughtOn: null, value: null, holder: randomUUID() })))
      .rejects.toMatchObject({ code: 'unknown_person' });
    await expect(as(SETUP, (ctx) => planAdd(ctx, { id, title: 'x', every: 1, unit: 'days', assignee: randomUUID(), startsOn: TODAY })))
      .rejects.toMatchObject({ code: 'unknown_person' });
  });
});
