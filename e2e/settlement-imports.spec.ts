// RAD-201 (ADR-013 §8): a card machine's and the store's settlement files, in a real browser's session, the real API and worker.
// Through the bank page: the kind chosen, the file picked, imported, the held ones closed. Synthetic references and amounts only.
// What is booked is read back from the journal, not the screen.
import { randomUUID } from 'node:crypto';
import { formatDate, indiaDate } from '@radcore/lib-common';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.describe.configure({ mode: 'serial', timeout: 180_000 });
test.use({ storageState: stateFor('accounts'), expectedStatuses: [403, 409, 422] });

const today = indiaDate(new Date());
const R = randomUUID().slice(0, 6).toUpperCase();
const ORIGIN = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const ref = (s: string) => `E2E-${s}-${R}`;
let api: APIRequestContext;

async function post<T>(path: string, data: unknown): Promise<{ status: number; body: T }> {
  const res = await api.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: ORIGIN } });
  return { status: res.status(), body: (await res.json()) as T };
}
async function get<T>(path: string, input: unknown): Promise<T> {
  const res = await api.get(`/api${path}?input=${enc(input)}`);
  expect(res.status(), `get ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

/** The report through the screen: the kind chosen, the file picked (uploaded and checked), imported; what the screen says once it's read. */
async function importReport(page: Page, source: 'card' | 'shopify', csv: string, shows?: RegExp): Promise<void> {
  await page.getByRole('radio', { name: source === 'card' ? /Card machine settlements/ : /Shopify payouts/ }).check();
  await page.getByLabel('The report (CSV or Excel)').setInputFiles({ name: `${source}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.getByText('Uploaded, and being checked.', { exact: false })).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: 'Check the file' }).click();
  // Nothing is booked yet: the kind, the rows and what they add up to are shown first.
  await expect(page.getByRole('heading', { name: 'Check before booking' })).toBeFocused();
  await expect(page.getByText(source === 'card' ? 'booked as card machine settlements' : 'booked as Shopify payouts', { exact: false })).toBeVisible();
  if (shows !== undefined) await expect(page.getByText(shows)).toBeVisible();
  await page.getByRole('button', { name: 'Book these payouts' }).click();
}
const said = (page: Page, text: string) => expect(page.locator('section[aria-labelledby]').filter({ hasText: /Settlement import of/ }).last()).toContainText(text, { timeout: 60_000 });

/** The entry a payout was booked as, found by the reason it carries (`<kind> payout <reference>`), or null. */
async function booked(reason: string) {
  const { items } = await get<{ items: { id: string; kind: string }[] }>('/journal', { filter: { from: today, to: today, kind: 'manual' }, limit: 100 });
  for (const e of items) {
    const one = await get<{ reason: string | null; lines: { account: { name: string }; debit: string; credit: string }[] }>(`/journal/${e.id}`, { id: e.id });
    if (one.reason === reason) return one.lines.map((l) => `${l.account.name} ${l.debit !== '0.00' ? `Dr ${l.debit}` : `Cr ${l.credit}`}`);
  }
  return null;
}

// The context a spec makes in beforeAll is closed here, or the next spec in the same worker fails in its own beforeAll
// with "apiRequestContext._wrapApiCall: Target page, context or browser has been closed".
let ctx: BrowserContext | undefined;
test.beforeAll(async ({ browser, baseURL }) => {
  ctx = await browser.newContext({ storageState: stateFor('accounts'), baseURL: baseURL! });
  api = ctx.request;
  await openYearFor(today);
});
test.afterAll(async () => { await ctx?.close(); });

test('a card machine file and a store payout file: what is booked, what is held, and held ones closed on the bank page', async ({ page }) => {
  const header = 'reference,date,net,fee';
  const card = [header, `${ref('C1')},${today},1000.00,20.00`, `${ref('C2')},${today},0.00,0.00`].join('\n');
  await page.goto('/accounts/bank');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // What the file must look like is said beside each kind.
  await expect(page.getByText('Columns: reference, date, net, fee.', { exact: false })).toHaveCount(2);
  await importReport(page, 'card', card, /2 rows add up to .*1,000\.00 for the bank and .*20\.00 in fees/);
  await said(page, '1 booked; 1 held, see below; 0 already here.');
  expect(await booked(`Card machine payout ${ref('C1')}`)).not.toBeNull();
  // The same file again changes nothing: both are already taken.
  await importReport(page, 'card', card);
  await said(page, '0 booked; 0 held, see below; 2 already here.');
  await importReport(page, 'shopify', [header, `${ref('S1')},${today},500.00,10.00`, `${ref('S2')},${today},0.00,0.00`].join('\n'));
  await said(page, '1 booked; 1 held, see below; 0 already here.');

  // The money: the bank debited by the net, the fee an expense, the settlements account credited by both. The held ones booked nothing.
  expect(await booked(`Card machine payout ${ref('C1')}`)).toEqual(['Bank Dr 1000.00', 'Card Machine Fees Dr 20.00', 'Card settlements Cr 1020.00']);
  expect(await booked(`Shopify payout ${ref('S1')}`)).toEqual(['Bank Dr 500.00', 'Online Store Fees Dr 10.00', 'Shopify settlements Cr 510.00']);
  expect(await booked(`Card machine payout ${ref('C2')}`)).toBeNull();
  expect(await booked(`Shopify payout ${ref('S2')}`)).toBeNull();

  // The held list shows both held ones, with the day they were paid and why.
  const table = page.getByRole('table', { name: 'Held payouts' });
  const row = (r: string) => table.getByRole('row').filter({ hasText: r });
  await expect(row(ref('C2'))).toContainText(formatDate(today));
  await expect(row(ref('C2'))).toContainText('The payout paid nothing into the bank');
  await expect(row(ref('S2'))).toBeVisible();
  await expect(table).not.toContainText(ref('C1'));

  // Left without closing, by Escape or "Keep it", the cursor goes back to the row's button.
  const closeC2 = page.getByRole('button', { name: `Close payout ${ref('C2')}` });
  for (const leave of [() => page.keyboard.press('Escape'), () => page.getByRole('dialog').getByRole('button', { name: 'Keep it' }).press('Enter')]) {
    await closeC2.press('Enter');
    await expect(page.getByRole('dialog').getByLabel('Reason')).toBeVisible();
    await leave();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(closeC2).toBeFocused();
  }
  // Closing one: a reason is asked, the box says it's done and focus goes to the status line.
  await closeC2.click();
  await page.getByRole('dialog').getByLabel('Reason').fill('E2E: booked by hand');
  await page.getByRole('dialog').getByRole('button', { name: 'Close payout', exact: true }).click();
  await expect(row(ref('C2'))).toHaveCount(0);
  const line = page.locator('section[aria-labelledby="held-payouts-h"] [role="status"][tabindex="-1"]');
  await expect(line).toHaveText('Payout closed');
  await expect(line).toBeFocused();
  expect(await booked(`Card machine payout ${ref('C2')}`)).toBeNull(); // closing books nothing

  // Closed by someone else while the box is open: the box says so, and Escape leaves focus on the status line, not lost.
  await page.getByRole('button', { name: `Close payout ${ref('S2')}` }).click();
  const [open] = await get<{ items: { id: string; reference: string }[] }>('/bank/held-payouts', {}).then((r) => r.items.filter((i) => i.reference === ref('S2')));
  expect((await post(`/bank/held-payouts/${open!.id}/close`, { id: open!.id, reason: 'E2E: closed elsewhere' })).status).toBe(200);
  await page.getByRole('dialog').getByLabel('Reason').fill('E2E: too late');
  await page.getByRole('dialog').getByRole('button', { name: 'Close payout', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('already closed');
  page.once('dialog', (d) => void d.accept()); // the reason was never sent, so closing asks (RAD-277)
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(line).toBeFocused();
  await expect(row(ref('S2'))).toHaveCount(0);
});

test('a report with a wrong amount is refused whole: the row is named and nothing is booked', async ({ page }) => {
  const good = ref('R1');
  await page.goto('/accounts/bank');
  await importReport(page, 'card', ['reference,date,net,fee', `${good},${today},300.00,5.00`, `${ref('R2')},${today},12x,0.00`].join('\n'));
  await said(page, 'Refused: nothing was booked.');
  await expect(page.getByRole('table', { name: 'Rows that refused the file' }).getByRole('row', { name: /3\s+net/ })).toBeVisible();
  expect(await booked(`Card machine payout ${good}`)).toBeNull(); // the good row waits with the bad one
  // Choosing nothing says what to choose, in words.
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('Choose what kind of file it is')).toBeVisible();
});

test('a file imported as the wrong kind is undone from the list, then imported as the right one', async ({ page }) => {
  const r = ref('U1');
  const csv = ['reference,date,net,fee', `${r},${today},700.00,0.00`].join('\n');
  await page.goto('/accounts/bank');
  await importReport(page, 'card', csv);
  await said(page, '1 booked; 0 held, see below; 0 already here.');
  // Taken again as the other kind, the file is refused, with the row named and what to do.
  await importReport(page, 'shopify', csv);
  await said(page, 'Refused: nothing was booked.');
  await expect(page.getByRole('table', { name: 'Rows that refused the file' })).toContainText('undo that import first');
  expect(await booked(`Shopify payout ${r}`)).toBeNull();
  // Undo: the box says what it reverses and asks why; the list then shows it undone and focus goes to the status line.
  const list = page.getByRole('table', { name: 'Settlement imports made' });
  const newestCard = list.getByRole('row').filter({ hasText: 'card.csv' }).first(); // newest first: this test's file
  await expect(newestCard).toContainText('Imported');
  const dialog = page.getByRole('dialog');
  // Left without undoing, by Escape or "Keep it", the cursor goes back to the button, not to the empty status line.
  const undo = newestCard.getByRole('button', { name: /^Undo the import/ });
  for (const leave of [() => page.keyboard.press('Escape'), () => dialog.getByRole('button', { name: 'Keep it' }).press('Enter')]) {
    await undo.press('Enter');
    await expect(dialog).toContainText('reverses every payout');
    await leave();
    await expect(dialog).toHaveCount(0);
    await expect(undo).toBeFocused();
  }
  await undo.click();
  await expect(dialog).toContainText('reverses every payout');
  await dialog.getByLabel('Reason').fill('E2E: chose the wrong kind');
  await dialog.getByRole('button', { name: 'Undo', exact: true }).click();
  const line = page.locator('section[aria-labelledby="settle-list-h"] [role="status"][tabindex="-1"]');
  await expect(line).toHaveText('Undone. The payouts were reversed.');
  await expect(line).toBeFocused();
  await expect(newestCard).toContainText('Undone');
  // Now the right kind books it.
  await importReport(page, 'shopify', csv);
  await said(page, '1 booked; 0 held, see below; 0 already here.');
  expect(await booked(`Shopify payout ${r}`)).toEqual(['Bank Dr 700.00', 'Shopify settlements Cr 700.00']);
});

test('picking another file drops the first: while the second uploads, or when its upload fails, the check step can’t be reached', async ({ page }) => {
  const csv = (r: string) => Buffer.from(['reference,date,net,fee', `${r},${today},10.00,0.00`].join('\n'));
  const S3 = new RegExp(`:${process.env['E2E_S3_PORT'] ?? 8333}/`);
  await page.goto('/accounts/bank');
  await page.getByRole('radio', { name: /Card machine settlements/ }).check();
  const input = page.getByLabel('The report (CSV or Excel)');
  await input.setInputFiles({ name: 'a.csv', mimeType: 'text/csv', buffer: csv(ref('A1')) });
  await expect(page.getByText('Uploaded, and being checked.', { exact: false })).toBeVisible({ timeout: 45_000 });
  // A slow second upload: the first file's id is already gone, so Check says to choose a file and shows nothing of either.
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route(S3, async (route) => { await held; await route.continue(); });
  await input.setInputFiles({ name: 'b.csv', mimeType: 'text/csv', buffer: csv(ref('B1')) });
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('Choose the report file first').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Check before booking' })).toHaveCount(0);
  release();
  await expect(page.getByText('Uploaded, and being checked.', { exact: false })).toBeVisible({ timeout: 45_000 });
  await page.unroute(S3);
  // A second upload that fails: nothing stands for the first file, the problem is said, and Check still can't go on.
  await page.route(S3, (route) => route.fulfill({ status: 403, headers: { 'access-control-allow-origin': '*' }, body: 'denied' }));
  await input.setInputFiles({ name: 'c.csv', mimeType: 'text/csv', buffer: csv(ref('C1')) });
  await expect(page.getByRole('alert').filter({ hasText: /file store refused|couldn’t be uploaded|Check the connection/ })).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByRole('heading', { name: 'Check before booking' })).toHaveCount(0);
  await page.unroute(S3);
  expect(await booked(`Card machine payout ${ref('A1')}`)).toBeNull();
});

test('no file, an empty file, or a file still uploading: both import forms say what to do, never "report it"', async ({ page }) => {
  const S3 = new RegExp(`:${process.env['E2E_S3_PORT'] ?? 8333}/`);
  await page.goto('/accounts/bank');
  await expect(page.getByRole('heading', { name: 'Import a statement' })).toBeVisible();
  await page.getByRole('radio', { name: /Card machine settlements/ }).check();
  const forms = [
    { file: page.getByLabel('The report (CSV or Excel)'), submit: page.getByRole('button', { name: 'Check the file' }) },
    { file: page.getByLabel('The bank’s file (CSV or Excel)'), submit: page.getByRole('button', { name: 'Import the statement' }) },
  ];
  const unshown = page.getByText('This screen cannot save');
  for (const { file, submit } of forms) {
    await submit.click(); // no file
    await expect(page.getByText('Choose the report file first').or(page.getByText('Choose the bank’s file first')).first()).toBeVisible();
    // The refused save put the cursor on the file box, which names its message (RAD-242).
    await expect(file).toBeFocused();
    await expect(file).toHaveAttribute('aria-invalid', 'true');
    await expect(file).toHaveAccessibleDescription(/^Choose the (report|bank’s) file first$/);
    await expect(unshown).toHaveCount(0);
    await file.setInputFiles({ name: 'empty.csv', mimeType: 'text/csv', buffer: Buffer.alloc(0) }); // an empty file
    await expect(page.getByText('The file is empty. Choose the file with its rows.').first()).toBeVisible();
    await submit.click();
    await expect(unshown).toHaveCount(0);
    let release!: () => void; // a file still uploading
    const held = new Promise<void>((r) => { release = r; });
    await page.route(S3, async (route) => { await held; await route.continue(); });
    await file.setInputFiles({ name: 'slow.csv', mimeType: 'text/csv', buffer: Buffer.from(`reference,date,net,fee\n${ref('X1')},${today},1.00,0.00`) });
    await submit.click();
    await expect(unshown).toHaveCount(0);
    release();
    await expect(page.getByText('Uploaded, and being checked.', { exact: false }).first()).toBeVisible({ timeout: 45_000 });
    await page.unroute(S3);
    await page.reload(); // each form starts clean
    await page.getByRole('radio', { name: /Card machine settlements/ }).check();
  }
});

test('a refusal of the last file goes when another is picked (RAD-239)', async ({ page }) => {
  await page.goto('/accounts/bank');
  const file = page.getByLabel('The bank’s file (CSV or Excel)');
  const csv = (r: string) => Buffer.from(`reference,date,net,fee\n${r},${today},1.00,0.00`);
  await file.setInputFiles({ name: 'one.csv', mimeType: 'text/csv', buffer: csv(ref('V1')) });
  await expect(page.getByText('Uploaded, and being checked.', { exact: false }).first()).toBeVisible({ timeout: 45_000 });
  for (const c of ['Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance']) await page.getByRole('textbox', { name: `${c} column`, exact: true }).fill(c);
  await page.route('**/api/bank/statement-imports', (route) => route.fulfill({ status: 422, contentType: 'application/json',
    body: JSON.stringify({ code: 'upload_refused', message: 'refused', issues: [], requestId: 'e2e' }) }));
  await page.getByRole('button', { name: 'Import the statement' }).click();
  const refused = page.getByRole('alert').filter({ hasText: 'refused when it was checked' });
  await expect(refused).toBeVisible();
  await file.setInputFiles({ name: 'two.csv', mimeType: 'text/csv', buffer: csv(ref('V2')) });
  await expect(refused).toHaveCount(0);
  await page.unroute('**/api/bank/statement-imports');
});

test('the screen is usable by keyboard, at 320 px and in the dark, and axe finds nothing serious', async ({ page }) => {
  await page.goto('/accounts/bank');
  const radios = page.getByRole('radio');
  await expect(page.getByRole('heading', { name: 'Import a settlement file' })).toBeVisible();
  // The second kind is chosen without a mouse (retried: the first keys may come before the page is live).
  await expect(async () => {
    await radios.first().focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await expect(radios.nth(1)).toBeChecked({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await page.getByLabel('The report (CSV or Excel)').focus();
  await page.keyboard.press('Tab'); // on to the button
  await expect(page.getByRole('button', { name: 'Check the file' })).toBeFocused();
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
});
