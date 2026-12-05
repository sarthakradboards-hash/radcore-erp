// RAD-193 (M6-O2) on a real PostgreSQL, as the app login: projects and the task board. A person at `own` sees their own
// tasks; with tasks:allocate also the unallocated ones. Two people allocating one task at once: the second is told
// task_taken. Done stamps who and when, and moving out clears it. Each test makes its own project and people.
import { randomBytes, randomUUID } from 'node:crypto';
import { allocate, boardColumn, endProject, handProject, moveOnBoard, newProject, newTask, openProjects, taskPeople } from '@radcore/lib-ops';
import { AppError, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const letters = () => [...randomBytes(8)].map((b) => String.fromCharCode(97 + (b % 26))).join('');

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the task board tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('task board', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, p, randomUUID(), fn);
  async function owner<T extends pg.QueryResultRow>(text: string, values: unknown[]): Promise<T[]> {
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
  // Operations holds tasks:read at `all`, so a seeded operations person is one the allocation accepts.
  const person = async (role = 'operations') => (await owner<{ id: string }>(
    "insert into radcore.users (email, display_name, role, status, password_hash) values ($1, $2, $3, 'active', 'test') returning id", [`${letters()}@example.test`, `Person ${letters()}`, role]))[0]?.id ?? '';
  /** Someone at `own`: their own tasks only. */
  const worker = (userId: string): Principal => ({ kind: 'user', userId, permissions: ['tasks:read', 'tasks:write'], ownScope: ['tasks:read', 'tasks:write'] });
  /** The operations lead: every task, the unallocated pool, projects. */
  const lead = (userId: string): Principal => ({ kind: 'user', userId, permissions: ['tasks:read', 'tasks:write', 'tasks:allocate'] });
  const names = () => `Project ${letters()}`;
  const column = (p: Principal, project: string, status: 'todo' | 'doing' | 'done' = 'todo') =>
    as(p, (ctx) => boardColumn(ctx, { limit: 50, filter: { project, status } })).then((r) => r.items);
  async function setup() {
    const boss = lead(await person());
    const project = (await as(boss, (ctx) => newProject(ctx, { name: names() }))).id;
    const add = async (title: string) => (await as(boss, (ctx) => newTask(ctx, { project, title }))).id;
    return { boss, project, add };
  }

  it('lists open projects, and refuses a second open project with the same name', async () => {
    const boss = lead(await person());
    const name = names();
    const { id } = await as(boss, (ctx) => newProject(ctx, { name }));
    expect((await as(boss, (ctx) => openProjects(ctx))).items).toContainEqual({ id, name });
    await expect(as(boss, (ctx) => newProject(ctx, { name: `  ${name.toUpperCase()} ` }))).rejects.toMatchObject({ code: 'project_taken' });
    await owner('update radcore.projects set closed_at = now() where id = $1', [id]);
    expect((await as(boss, (ctx) => openProjects(ctx))).items.map((p) => p.id)).not.toContain(id);
    await as(boss, (ctx) => newProject(ctx, { name })); // a closed project frees its name
    await expect(as(boss, (ctx) => newTask(ctx, { project: id, title: 'Too late' }))).rejects.toMatchObject({ code: 'project_closed' });
    await expect(as(boss, (ctx) => newTask(ctx, { project: randomUUID(), title: 'Nowhere' }))).rejects.toMatchObject({ code: 'unknown_project' });
  });

  it('closes a project, which frees its name and refuses new tasks; hands it on only to someone who may see tasks', async () => {
    const { boss, project } = await setup();
    const [row] = await owner<{ name: string; owner: string }>('select name, owner from radcore.projects where id = $1', [project]);
    const asha = await person();
    await as(boss, (ctx) => handProject(ctx, { id: project, owner: asha }));
    expect((await owner<{ owner: string }>('select owner from radcore.projects where id = $1', [project]))[0]?.owner).toBe(`user:${asha}`);
    await expect(as(boss, (ctx) => handProject(ctx, { id: project, owner: randomUUID() }))).rejects.toMatchObject({ code: 'unknown_person' });
    await expect(as(boss, (ctx) => handProject(ctx, { id: randomUUID(), owner: asha }))).rejects.toMatchObject({ code: 'not_found' });
    await as(boss, (ctx) => endProject(ctx, { id: project }));
    await as(boss, (ctx) => endProject(ctx, { id: project })); // closing again changes nothing
    await expect(as(boss, (ctx) => newTask(ctx, { project, title: 'Late' }))).rejects.toMatchObject({ code: 'project_closed' });
    await as(boss, (ctx) => newProject(ctx, { name: row?.name ?? '' }));
    await expect(as(boss, (ctx) => endProject(ctx, { id: randomUUID() }))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('adds a task for oneself or, with tasks:allocate, for another; anyone else adding for another is refused', async () => {
    const { boss, project } = await setup();
    const [asha, ravi] = [await person('sales'), await person('sales')];
    const owned = async (id: string) => (await owner<{ owner: string | null }>('select owner from radcore.tasks where id = $1', [id]))[0]?.owner;
    const bossId = boss.kind === 'user' ? boss.userId : '';
    expect(await owned((await as(boss, (ctx) => newTask(ctx, { project, title: 'Mine', owner: bossId }))).id)).toBe(`user:${bossId}`);
    expect(await owned((await as(boss, (ctx) => newTask(ctx, { project, title: 'Hers', owner: asha }))).id)).toBe(`user:${asha}`);
    expect(await owned((await as(worker(asha), (ctx) => newTask(ctx, { project, title: 'Own', owner: asha }))).id)).toBe(`user:${asha}`);
    await expect(as(worker(asha), (ctx) => newTask(ctx, { project, title: 'Not yours', owner: ravi }))).rejects.toMatchObject({ code: 'not_own_task' });
    await expect(as(boss, (ctx) => newTask(ctx, { project, title: 'Nobody', owner: randomUUID() }))).rejects.toMatchObject({ code: 'unknown_person' });
  });

  it('shows a worker only their own tasks, and the pool only to a holder of tasks:allocate', async () => {
    const { boss, project, add } = await setup();
    const asha = await person();
    const mine = await add('Pool task');
    expect((await column(boss, project)).map((t) => t.title)).toEqual(['Pool task']);
    expect(await column(worker(asha), project)).toEqual([]);
    await as(boss, (ctx) => allocate(ctx, { id: mine, from: null, to: asha }));
    const seen = await column(worker(asha), project);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.owner).toMatchObject({ kind: 'user', id: asha });
    // What a worker adds is theirs, so it stays in their sight.
    const own = (await as(worker(asha), (ctx) => newTask(ctx, { project, title: 'Mine' }))).id;
    expect((await column(worker(asha), project)).map((t) => t.id)).toContain(own);
  });

  it('refuses the second of two people allocating one task at once', async () => {
    const { boss, add } = await setup();
    const [a, b] = [await person(), await person()];
    const id = await add('Contested');
    const results = await Promise.allSettled([
      as(boss, (ctx) => allocate(ctx, { id, from: null, to: a })), as(boss, (ctx) => allocate(ctx, { id, from: null, to: b })),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected');
    expect(lost?.status === 'rejected' && lost.reason instanceof AppError && lost.reason.code).toBe('task_taken');
    const [row] = await owner<{ owner: string }>('select owner from radcore.tasks where id = $1', [id]);
    expect([`user:${a}`, `user:${b}`]).toContain(row?.owner);
    // Allocating again from the owner the screen saw works; from a stale owner, it doesn't.
    const winner = row?.owner.slice(5) ?? '';
    await as(boss, (ctx) => allocate(ctx, { id, from: winner, to: a }));
    await expect(as(boss, (ctx) => allocate(ctx, { id, from: null, to: a }))).rejects.toMatchObject({ code: 'task_taken' });
    await expect(as(boss, (ctx) => allocate(ctx, { id: randomUUID(), from: null, to: a }))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('allocates only to an active person who may see tasks', async () => {
    const { boss, add } = await setup();
    const id = await add('Somebody');
    await expect(as(boss, (ctx) => allocate(ctx, { id, from: null, to: randomUUID() }))).rejects.toMatchObject({ code: 'unknown_person' });
    const off = await person();
    expect((await as(boss, (ctx) => taskPeople(ctx))).items.map((p) => p.id)).toContain(off);
    await owner("update radcore.users set status = 'disabled', password_hash = null where id = $1", [off]);
    expect((await as(boss, (ctx) => taskPeople(ctx))).items.map((p) => p.id)).not.toContain(off);
    await expect(as(boss, (ctx) => allocate(ctx, { id, from: null, to: off }))).rejects.toMatchObject({ code: 'unknown_person' });
  });

  it('moves a task between columns; done stamps who and when, and moving out clears both', async () => {
    const { boss, project, add } = await setup();
    const id = await add('Move me');
    const row = () => owner<{ status: string; done_at: string | null; done_by: string | null }>('select status, done_at, done_by from radcore.tasks where id = $1', [id]).then((r) => r[0]);
    await as(boss, (ctx) => moveOnBoard(ctx, { id, status: 'doing' }));
    expect((await column(boss, project, 'doing')).map((t) => t.id)).toEqual([id]);
    await as(boss, (ctx) => moveOnBoard(ctx, { id, status: 'done' }));
    expect(await row()).toMatchObject({ status: 'done', done_by: boss.kind === 'user' ? `user:${boss.userId}` : '' });
    expect((await row())?.done_at).not.toBeNull();
    const stamped = (await row())?.done_at;
    await as(boss, (ctx) => moveOnBoard(ctx, { id, status: 'done' })); // again: nothing re-stamped
    expect((await row())?.done_at).toEqual(stamped);
    await as(boss, (ctx) => moveOnBoard(ctx, { id, status: 'todo' }));
    expect(await row()).toMatchObject({ status: 'todo', done_at: null, done_by: null });
  });

  it('lets someone who writes all tasks move an unallocated one, but not a worker at own scope', async () => {
    const { add } = await setup();
    const id = await add('Pool');
    const everyone: Principal = { kind: 'user', userId: await person(), permissions: ['tasks:read', 'tasks:write'] };
    await as(everyone, (ctx) => moveOnBoard(ctx, { id, status: 'doing' }));
    await expect(as(worker(await person('sales')), (ctx) => moveOnBoard(ctx, { id, status: 'todo' }))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('lets a worker move only their own task; another’s is as if there were none', async () => {
    const { boss, add } = await setup();
    const [asha, ravi] = [await person('sales'), await person('sales')];
    const id = await add('Asha’s');
    await as(boss, (ctx) => allocate(ctx, { id, from: null, to: asha }));
    await expect(as(worker(ravi), (ctx) => moveOnBoard(ctx, { id, status: 'doing' }))).rejects.toMatchObject({ code: 'not_found' });
    await as(worker(asha), (ctx) => moveOnBoard(ctx, { id, status: 'doing' }));
  });
});
