// RAD-277: the date boxes of a list's filter, the job register and bank reconciliation, which aren't kit forms. A half-typed date, or a range
// the wrong way round, is refused in the page's own words and the list stays as it was. All three engines, at 320 px.
import { randomUUID } from 'node:crypto';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), viewport: { width: 320, height: 720 } });
const HALF = 'Type the whole date, or leave the box empty.';
const half = (box: HTMLInputElement) => box.validity.badInput;

test('a list filter refuses a half-typed date and a reversed range, and one press on Clear clears', async ({ page }) => {
  await page.goto('/sales/orders');
  const bar = page.getByRole('search');
  const open = page.getByRole('button', { name: 'Filters' });
  if (await open.isVisible()) await open.click();
  const [from, to, clear] = [page.getByLabel('From date'), page.getByLabel('To date'), page.getByRole('button', { name: 'Clear', exact: true })];
  let asked = 0;
  page.on('request', (r) => { if (r.url().includes('/api/sales/orders')) asked += 1; });

  for (const enter of [false, true]) {
    await from.pressSequentially('12/');
    const before = asked;
    if (enter) await from.press('Enter');
    else await bar.getByRole('button', { name: 'Show' }).click();
    await expect(page.getByRole('alert').filter({ hasText: HALF })).toBeVisible();
    expect(asked).toBe(before);
    await clear.click();
    await expect(page.getByRole('alert').filter({ hasText: HALF })).toHaveCount(0);
    expect(await from.evaluate(half)).toBe(false);
    await expect(from).toHaveValue('');
  }

  await from.fill('2026-12-31');
  await to.fill('2026-01-01');
  await bar.getByRole('button', { name: 'Show' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The start date is after the end date' })).toBeVisible();
  await clear.click();
  await expect(from).toHaveValue('');
  await expect(to).toHaveValue('');
  // Not Next's page announcer, a permanent empty alert.
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
});

test('the job register refuses a half-typed date and keeps its list', async ({ page }) => {
  // The page's own first read is over before reads are counted: WebKit can send it after the table shows.
  const first = page.waitForResponse((r) => r.url().includes('/api/jobs/register'));
  await page.goto('/workshop/register');
  await first;
  const from = page.getByLabel('In from');
  await expect(page.getByRole('table', { name: 'Job register' })).toBeVisible();
  // On a phone the filters are behind the list's Filters button.
  await page.getByRole('button', { name: 'Filters' }).click();
  let asked = 0;
  page.on('request', (r) => { if (r.url().includes('/api/jobs/register')) asked += 1; });
  await from.pressSequentially('12/');
  await from.blur();
  await expect(page.getByRole('alert').filter({ hasText: HALF })).toBeVisible();
  expect(asked).toBe(0);
});

test('bank reconciliation says a date is half typed', async ({ page, baseURL }) => {
  // The date box shows only once there is a bank account.
  const chart = (await (await page.request.get(`/api/accounts?input=${encodeURIComponent('{}')}`)).json()) as { items: { id: string; systemKey: string | null }[] };
  const made = await page.request.post('/api/accounts', { headers: { 'idempotency-key': randomUUID(), origin: baseURL! },
    data: { name: `E2E recon ${randomUUID().slice(0, 8)}`, parentId: chart.items.find((a) => a.systemKey === 'bank')!.id } });
  expect(made.status(), await made.text()).toBe(200);
  await page.goto('/accounts/bank/reconciliation?date=');
  const box = page.getByLabel('As at');
  await box.pressSequentially('12/');
  await box.blur();
  await expect(page.getByRole('alert').filter({ hasText: HALF })).toBeVisible();
  expect(await box.evaluate(half)).toBe(true);
});
