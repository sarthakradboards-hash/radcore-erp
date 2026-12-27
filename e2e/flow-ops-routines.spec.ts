// Routines make tasks, ticked in My work (RAD-192, M6-O1), in a real browser. Operations sets up a daily routine for a
// salesperson; the scheduled job's service runs (twice, as a retry or a second run would) and makes the day's task once;
// the salesperson opens My work twice and no task is added by looking; an overdue task is flagged; they tick the routine's
// task done and it leaves the list. The job runs here through its service, as the worker's pg-boss would at 00:05.
import { randomBytes, randomUUID } from 'node:crypto';
import { makeRoutineTasks } from '@radcore/lib-ops';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import type { Page } from '@playwright/test';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, type Person } from './people.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

const APP_URL = process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e';
const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const u = randomBytes(3).toString('hex');
const TITLE = `Count the till ${u}`;
const LATE = `Chase the courier ${u}`;
let setup: Person;
let worker: Person;

/** The job's service as the worker runs it. */
async function runJob() {
  const pool = new pg.Pool({ connectionString: APP_URL, max: 1 });
  try {
    await runInTransaction(createDatabase(pool), { readOnly: false, isolation: 'read committed' },
      { kind: 'system', name: 'routine-tasks', permissions: ['tasks:write'] }, randomUUID(), (ctx) => makeRoutineTasks(ctx));
  } finally {
    await pool.end();
  }
}
async function rows<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
  const db = new pg.Client({ connectionString: SEED_URL });
  await db.connect();
  try {
    await db.query('begin');
    await db.query("select set_config('app.principal', 'system:e2e-seed', true)");
    const { rows: out } = await db.query<T>(text, values);
    await db.query('commit');
    return out;
  } finally {
    await db.end();
  }
}
const taskRows = (title: string) => rows<{ status: string; owner: string | null }>('select status, owner from radcore.tasks where title = $1', [title]);

async function signIn(page: Page, baseURL: string, person: Person) {
  const api = await apiSignIn(baseURL, person.email);
  await page.context().addCookies((await api.storageState()).cookies);
  await api.dispose();
}

test.beforeAll(async () => {
  setup = await seedPerson('operations', { name: `E2E Ops ${u}` });
  worker = await seedPerson('sales', { name: `E2E Seller ${u}` });
});

test('operations sets up a daily routine for the salesperson', async ({ page, baseURL }) => {
  await signIn(page, baseURL!, setup);
  await page.goto('/tasks/routines');
  await expect(page.getByRole('heading', { name: 'Routines' })).toBeVisible();
  await page.getByRole('button', { name: 'Add a routine' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('What is to be done').fill(TITLE);
  await dialog.getByLabel('Who does it').selectOption({ label: worker.name });
  await dialog.getByLabel('How often').selectOption({ label: 'Every day' });
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  const row = page.getByRole('row', { name: new RegExp(TITLE) });
  await expect(row).toContainText(worker.name);
  await expect(row).toContainText('Every day');
  await expect(row).toContainText('Running');
  await expectAccessible(page);
});

test('the job makes the day’s task once, however often it runs, and the salesperson sees it in My work', async ({ page, baseURL }) => {
  await runJob();
  await runJob();
  expect(await taskRows(TITLE)).toEqual([{ status: 'todo', owner: `user:${worker.id}` }]);
  // An overdue task of the person's own, from before.
  await rows("insert into radcore.tasks (title, owner, due_on) values ($1, $2, $3)", [LATE, `user:${worker.id}`, '2020-01-01']);

  await signIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await expect(page.getByRole('row', { name: new RegExp(TITLE) })).toContainText('Open');
  await expect(page.getByRole('row', { name: new RegExp(LATE) })).toContainText('Overdue');
  // Opening the screen again, and again, makes nothing (RC-177).
  await page.reload();
  await page.reload();
  await expect(page.getByRole('row', { name: new RegExp(TITLE) })).toHaveCount(1);
  expect(await taskRows(TITLE)).toHaveLength(1);
  await expectAccessible(page);
});

test('the salesperson ticks the task done and it leaves their list', async ({ page, baseURL }) => {
  await signIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await page.getByRole('button', { name: `Mark “${TITLE}” done` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark done', exact: true }).click();
  await expect(page.getByRole('row', { name: new RegExp(TITLE) })).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: `“${TITLE}” is done` })).toBeVisible();
  expect(await taskRows(TITLE)).toEqual([{ status: 'done', owner: `user:${worker.id}` }]);
  // The next run, the same day, makes no second task.
  await runJob();
  expect(await taskRows(TITLE)).toHaveLength(1);
});
