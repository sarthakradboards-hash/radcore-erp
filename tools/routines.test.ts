// RAD-192 (O1) on a real PostgreSQL, as the app login: routines make tasks by the daily job and never on reading a screen;
// a rerun makes none twice; the person ticks their own in My work, with overdue ones flagged. Each test makes its own
// people and routines, so the shuffled order doesn't matter; the date is faked (a Thursday) for the job.
import { randomBytes, randomUUID } from 'node:crypto';
import { makeRoutineTasks, myOpenTasks, routineAdd, routineList, tick } from '@radcore/lib-ops';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const JOB: Principal = { kind: 'system', name: 'routine-tasks', permissions: ['tasks:write'] };
const SETUP: Principal = { kind: 'system', name: 'test-setup', permissions: ['routines:setup', 'tasks:read'] };
const TODAY = '2026-01-15'; // a Thursday
const letters = () => [...randomBytes(8)].map((b) => String.fromCharCode(97 + (b % 26))).join('');

describe.skipIf(!url || !superUrl)('routines and My work', { timeout: 30_000 }, () => {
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
  const person = async (status = 'active') => (await owner<{ id: string }>(
    `insert into radcore.users (email, display_name, role, status, password_hash) values ($1, $2, 'operations', $3,
      case when $3 = 'active' then 'test' end) returning id`, [`${letters()}@example.test`, `Ops ${letters()}`, status]))[0]?.id ?? '';
  /** An ordinary person: their own tasks only. */
  const own = (userId: string): Principal => ({ kind: 'user', userId, permissions: ['tasks:read', 'tasks:write'], ownScope: ['tasks:read', 'tasks:write'] });
  const routine = (userId: string, every: 'daily' | 'weekly' | 'monthly', onDay: number | null = null, startsOn = '2026-01-01') =>
    as(SETUP, (ctx) => routineAdd(ctx, { title: `Check ${letters()}`, assignee: userId, every, onDay, startsOn })).then((r) => r.id);
  const tasksOf = (routineId: string) => owner<{ owner: string | null; due_on: string; status: string }>(
    'select owner, due_on::text, status from radcore.tasks where routine_id = $1', [routineId]);
  const runJob = () => as(JOB, (ctx) => makeRoutineTasks(ctx));

  it('makes a due routine’s task for its person once, however many times the job runs', async () => {
    const me = await person();
    const daily = await routine(me, 'daily');
    const thursday = await routine(me, 'weekly', 4);
    const friday = await routine(me, 'weekly', 5);
    const fifteenth = await routine(me, 'monthly', 15);
    await runJob();
    await runJob();
    expect(await tasksOf(daily)).toEqual([{ owner: `user:${me}`, due_on: TODAY, status: 'todo' }]);
    expect(await tasksOf(thursday)).toHaveLength(1);
    expect(await tasksOf(fifteenth)).toHaveLength(1);
    expect(await tasksOf(friday)).toHaveLength(0);
  });

  it('makes nothing for a paused routine or one that has not started, and opening My work makes nothing', async () => {
    const me = await person();
    const paused = await routine(me, 'daily');
    await owner('update radcore.routines set active = false where id = $1', [paused]);
    const later = await routine(me, 'daily', null, '2026-02-01');
    const open = await routine(me, 'daily');
    await runJob();
    await as(own(me), (ctx) => myOpenTasks(ctx));
    await as(own(me), (ctx) => myOpenTasks(ctx));
    expect(await tasksOf(paused)).toHaveLength(0);
    expect(await tasksOf(later)).toHaveLength(0);
    expect(await tasksOf(open)).toHaveLength(1);
  });

  it('leaves a task unallocated when its person’s sign-in is off', async () => {
    const gone = await person();
    const r = await routine(gone, 'daily');
    await owner("update radcore.users set status = 'disabled' where id = $1", [gone]);
    await runJob();
    expect(await tasksOf(r)).toEqual([{ owner: null, due_on: TODAY, status: 'todo' }]);
  });

  it('lists a person’s own open tasks with the overdue ones flagged, and not another’s or the done', async () => {
    const me = await person();
    const other = await person();
    const [late] = await owner<{ id: string }>("insert into radcore.tasks (title, owner, due_on) values ('Late', $1, '2026-01-10') returning id", [`user:${me}`]);
    await owner("insert into radcore.tasks (title, owner, due_on) values ('Today', $1, $2)", [`user:${me}`, TODAY]);
    await owner("insert into radcore.tasks (title, owner) values ('No date', $1)", [`user:${me}`]);
    await owner("insert into radcore.tasks (title, owner, due_on) values ('Theirs', $1, $2)", [`user:${other}`, TODAY]);
    await owner("insert into radcore.tasks (title, owner, status, done_at, done_by) values ('Done', $1, 'done', now(), $1)", [`user:${me}`]);
    const { items } = await as(own(me), (ctx) => myOpenTasks(ctx));
    expect(items.map((t) => [t.title, t.overdue])).toEqual([['Late', true], ['Today', false], ['No date', false]]);
    expect(late?.id).toBe(items[0]?.id);
  });

  it('ticks a task done once, stamping who and when, and refuses another person’s', async () => {
    const me = await person();
    const other = await person();
    const [mine] = await owner<{ id: string }>("insert into radcore.tasks (title, owner) values ('Mine', $1) returning id", [`user:${me}`]);
    const [theirs] = await owner<{ id: string }>("insert into radcore.tasks (title, owner) values ('Theirs', $1) returning id", [`user:${other}`]);
    const [free] = await owner<{ id: string }>("insert into radcore.tasks (title) values ('Nobody') returning id");
    await as(own(me), (ctx) => tick(ctx, { id: mine?.id ?? '' }));
    await as(own(me), (ctx) => tick(ctx, { id: mine?.id ?? '' }));
    const [done] = await owner<{ status: string; done_by: string; stamped: boolean }>(
      'select status, done_by, done_at is not null as stamped from radcore.tasks where id = $1', [mine?.id]);
    expect(done).toEqual({ status: 'done', done_by: `user:${me}`, stamped: true });
    for (const id of [theirs?.id, free?.id, randomUUID()]) {
      await expect(as(own(me), (ctx) => tick(ctx, { id: id ?? '' }))).rejects.toMatchObject({ code: 'not_found' });
    }
    expect((await owner<{ status: string }>('select status from radcore.tasks where id = $1', [theirs?.id]))[0]?.status).toBe('todo');
  });

  it('refuses a routine for someone with no account, and lists routines with their person’s name', async () => {
    await expect(as(SETUP, (ctx) => routineAdd(ctx, { title: 'x', assignee: randomUUID(), every: 'daily', onDay: null, startsOn: TODAY })))
      .rejects.toMatchObject({ code: 'unknown_person' });
    const me = await person();
    const r = await routine(me, 'monthly', 31);
    const { items } = await as(SETUP, (ctx) => routineList(ctx));
    expect(items.find((i) => i.id === r)).toMatchObject({ assignee: me, every: 'monthly', onDay: 31, active: true });
  });

  it('keeps a routine’s day to its kind in the database too', async () => {
    const me = await person();
    await expect(owner("insert into radcore.routines (title, assignee, every, on_day, starts_on) values ('x', $1, 'weekly', 8, $2)",
      [`user:${me}`, TODAY])).rejects.toThrow(/ck_routines_on_day/);
    await expect(owner("insert into radcore.routines (title, assignee, every, on_day, starts_on) values ('x', $1, 'daily', 1, $2)",
      [`user:${me}`, TODAY])).rejects.toThrow(/ck_routines_on_day/);
  });
});
