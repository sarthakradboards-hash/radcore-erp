// Assets and maintenance (RAD-210, M6-O3), in a real browser. Operations keeps an asset and sets a monthly plan on it, one
// whose first visit is already late; the assigned person sees that visit in My work flagged overdue (and opening the screen
// again makes nothing); they tick it done with a note and the next visit is made, a month on from the day it was done.
import { randomBytes } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import { nextDue } from '@radcore/lib-ops';
import type { Page } from '@playwright/test';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, type Person } from './people.ts';

test.describe.configure({ mode: 'serial', timeout: 120_000 });

const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const u = randomBytes(3).toString('hex');
const ASSET = `Compressor ${u}`;
const PLAN = `Grease the bearings ${u}`;
let setup: Person;
let worker: Person;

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
const visits = () => rows<{ status: string; due_on: string; owner: string | null; done_note: string | null }>(
  `select t.status, t.due_on::text, t.owner, t.done_note from radcore.tasks t join radcore.maintenance_plans p on p.id = t.maintenance_id
   where p.title = $1 order by t.due_on`, [PLAN]);

async function signIn(page: Page, baseURL: string, person: Person) {
  const api = await apiSignIn(baseURL, person.email);
  await page.context().addCookies((await api.storageState()).cookies);
  await api.dispose();
}

test.beforeAll(async () => {
  setup = await seedPerson('operations', { name: `E2E Ops ${u}` });
  worker = await seedPerson('sales', { name: `E2E Fitter ${u}` });
});

test('operations keeps an asset and sets a monthly plan on it', async ({ page, baseURL }) => {
  await signIn(page, baseURL!, setup);
  await page.goto('/tasks/assets');
  await expect(page.getByRole('heading', { name: 'Assets and maintenance' })).toBeVisible();
  await page.getByRole('button', { name: 'Add an asset' }).click();
  const asset = page.getByRole('dialog');
  await asset.getByLabel('Name').fill(ASSET);
  await asset.getByLabel('Serial number').fill(`SN-${u}`);
  await asset.getByLabel('Where it is').fill('Workshop bay 2');
  await asset.getByLabel('Value (₹)').fill('125000.50');
  await asset.getByLabel('Held by').selectOption({ label: worker.name });
  await asset.getByRole('button', { name: 'Save', exact: true }).click();
  const row = page.getByRole('row', { name: new RegExp(ASSET) });
  await expect(row).toContainText(worker.name);
  await expect(row).toContainText('Workshop bay 2');
  await expect(row).toContainText('1,25,000.50');

  await row.getByRole('button', { name: `Actions for ${ASSET}` }).click();
  await page.getByRole('menuitem', { name: 'Maintenance' }).click();
  const plans = page.getByRole('dialog');
  await plans.getByLabel('What is to be done').fill(PLAN);
  await plans.getByLabel('Every', { exact: true }).fill('1');
  await plans.getByLabel('Counted in').selectOption({ label: 'Months' });
  await plans.getByLabel('Who does it').selectOption({ label: worker.name });
  await plans.getByLabel('First visit due').fill('2020-01-01'); // already late
  await plans.getByRole('button', { name: 'Add plan' }).click();
  const planRow = plans.getByRole('row', { name: new RegExp(PLAN) });
  await expect(planRow).toContainText('Every 1 months');
  await expect(planRow).toContainText('Overdue');
  await expectAccessible(page);
  expect(await visits()).toEqual([{ status: 'todo', due_on: '2020-01-01', owner: `user:${worker.id}`, done_note: null }]);
});

test('the fitter sees the overdue visit in My work, and looking makes nothing', async ({ page, baseURL }) => {
  await signIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await expect(page.getByRole('row', { name: new RegExp(PLAN) })).toContainText('Overdue');
  await page.reload();
  await page.reload();
  await expect(page.getByRole('row', { name: new RegExp(PLAN) })).toHaveCount(1);
  expect(await visits()).toHaveLength(1);
  await expectAccessible(page);
});

test('ticking it done with a note makes the next visit, a month on from today', async ({ page, baseURL }) => {
  await signIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await page.getByRole('button', { name: new RegExp(`Mark “${PLAN}.*” done`) }).click();
  await page.getByRole('dialog').getByLabel('Note (optional)').fill('Greased, one bearing worn');
  await page.getByRole('dialog').getByRole('button', { name: 'Mark done', exact: true }).click();
  const next = nextDue(indiaDate(new Date()), 1, 'months');
  await expect.poll(async () => (await visits()).map((v) => [v.status, v.due_on, v.done_note])).toEqual(
    [['done', '2020-01-01', 'Greased, one bearing worn'], ['todo', next, null]]);
  await page.reload();
  await expect(page.getByRole('row', { name: new RegExp(PLAN) })).toHaveCount(1);
  await expect(page.getByRole('row', { name: new RegExp(PLAN) })).toContainText('Open');
});

const NOTE_TASK = `Wipe the filters ${u}`;
const REFRESH_TASK = `Drain the tank ${u}`;
const addTask = (title: string) => rows('insert into radcore.tasks (title, owner, due_on) values ($1, $2, $3)', [title, `user:${worker.id}`, '2020-01-01']);

test('a double click on Done opens one note dialog with focus inside it', async ({ page, baseURL }) => {
  const title = `Oil the chain ${u}`;
  await addTask(title);
  await signIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await page.getByRole('button', { name: `Mark “${title}” done` }).dblclick();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.getByRole('dialog').getByLabel('Note (optional)')).toBeFocused();
});

test.describe('when the server fails', () => {
test.use({ expectedStatuses: [500] });
test('a failed tick keeps the dialog open and the note, and a retry saves it', async ({ page, baseURL }) => {
  await addTask(NOTE_TASK);
  await signIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await page.route('**/api/tasks/*/done', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
  await page.getByRole('button', { name: `Mark “${NOTE_TASK}” done` }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Note (optional)').fill('Filters were clogged');
  await dialog.getByRole('button', { name: 'Mark done', exact: true }).click();
  await expect(dialog.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
  await expect(dialog.getByLabel('Note (optional)')).toHaveValue('Filters were clogged');
  await page.unroute('**/api/tasks/*/done');
  await dialog.getByRole('button', { name: 'Mark done', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('row', { name: new RegExp(NOTE_TASK) })).toHaveCount(0);
  expect(await rows<{ done_note: string }>('select done_note from radcore.tasks where title = $1', [NOTE_TASK])).toEqual([{ done_note: 'Filters were clogged' }]);
});

test('a ticked task stays off the list when the refresh after it fails', async ({ page, baseURL }) => {
  await addTask(REFRESH_TASK);
  await signIn(page, baseURL!, worker);
  await page.goto('/tasks/my-work');
  await expect(page.getByRole('row', { name: new RegExp(REFRESH_TASK) })).toHaveCount(1);
  await page.route('**/api/my-work', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
  await page.getByRole('button', { name: `Mark “${REFRESH_TASK}” done` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark done', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('row', { name: new RegExp(REFRESH_TASK) })).toHaveCount(0);
  expect(await rows<{ status: string }>('select status from radcore.tasks where title = $1', [REFRESH_TASK])).toEqual([{ status: 'done' }]);
});
});

test('adding a plan clears the form, so another press adds no second plan', async ({ page, baseURL }) => {
  await signIn(page, baseURL!, setup);
  await page.goto('/tasks/assets');
  await page.getByRole('row', { name: new RegExp(ASSET) }).getByRole('button', { name: `Actions for ${ASSET}` }).click();
  await page.getByRole('menuitem', { name: 'Maintenance' }).click();
  const plans = page.getByRole('dialog');
  const second = `Check the belts ${u}`;
  await plans.getByLabel('What is to be done').fill(second);
  await plans.getByLabel('Who does it').selectOption({ label: worker.name });
  await plans.getByRole('button', { name: 'Add plan' }).click();
  await expect(plans.getByRole('row', { name: new RegExp(second) })).toBeVisible();
  await expect(plans.getByLabel('What is to be done')).toHaveValue('');
  await plans.getByRole('button', { name: 'Add plan' }).click(); // empty now: refused, nothing added
  await expect(plans.getByText('Enter what is to be done')).toBeVisible();
  expect(await rows<{ n: string }>('select count(*) n from radcore.maintenance_plans where title = $1', [second])).toEqual([{ n: '1' }]);
});
