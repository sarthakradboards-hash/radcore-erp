// After a refused save the cursor goes to the first field with an error, pickers included (RAD-240): the customer, an item
// in a line, and an issue the server sends back. Also at 320 px, where the box must not sit under the sticky header.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, showTheme, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), expectedStatuses: [422] });

const u = randomUUID().slice(0, 6).toUpperCase();
const CUSTOMER = `Focus customer ${u}`;
const ITEM = `Focus part ${u}`;

async function post<T>(request: APIRequestContext, baseURL: string, path: string, data: unknown): Promise<T> {
  const res = await request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: baseURL } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    // The quote and invoice here are priced with GST, so the rate is this file's own, not one another file happens to make.
    const rate = await r.put('/api/gst/rates', { headers: { 'idempotency-key': randomUUID(), origin: baseURL! },
      data: { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' } });
    expect(rate.status(), await rate.text()).toBe(200);
    const { id: categoryId } = await post<{ id: string }>(r, baseURL!, '/item-categories', { name: `Focus goods ${u}` });
    const { id: itemId } = await post<{ id: string }>(r, baseURL!, '/items', { sku: `FP-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS', barcode: null,
      serialised: false, hasChassis: false, purchasePrice: '100' });
    await post(r, baseURL!, '/items', { sku: `FQ-${u}`, name: `Focus panel ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null,
      serialised: false, hasChassis: false, purchasePrice: '100' });
    const { id: placeId } = await post<{ id: string }>(r, baseURL!, '/stock/locations', { code: `FP-${u}`, name: `Focus store ${u}`, kind: 'store' });
    const today = indiaDate(new Date());
    await openYearFor(today);
    await receiveStock([{ itemId, qty: '5', rate: '100' }], placeId, today);
    await post(r, baseURL!, '/parties', { name: CUSTOMER, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: `${u} Road`, addressLine2: null, city: 'Pune', pincode: '411001' });
  } finally {
    await admin.close();
  }
});

/** Focused, marked invalid, and described by its message; and below the sticky header. */
async function expectFocused(page: Page, name: string) {
  const box = page.getByRole('combobox', { name });
  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  const message = await box.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby')!.split(' ').pop()!)?.textContent);
  expect(message).toBeTruthy();
  const top = await box.evaluate((el) => el.getBoundingClientRect().top);
  const header = await page.locator('.shell-header').evaluate((el) => el.getBoundingClientRect().bottom);
  expect(top).toBeGreaterThanOrEqual(header);
}

for (const width of [1280, 320]) {
  test(`a refused quote focuses the customer, then the item, then the server's field, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await page.goto('/sales/quotes/new');
    const save = page.getByRole('button', { name: 'Save the quote', exact: true });
    await save.click();
    await expectFocused(page, 'Customer');

    const customer = page.getByRole('combobox', { name: 'Customer' });
    await customer.fill(CUSTOMER);
    await page.getByRole('option', { name: CUSTOMER }).first().click();
    await save.click();
    await expectFocused(page, 'Item');

    const line = page.getByRole('group', { name: /^Line 1\b/ });
    await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
    await page.getByRole('option', { name: ITEM }).first().click();
    await line.getByLabel('Quantity').fill('1');
    await line.getByLabel('Rate').fill('100');
    await page.route('**/api/sales/quotes', (route) => route.fulfill({ status: 422, contentType: 'application/json',
      body: JSON.stringify({ code: 'validation_failed', message: 'Refused', requestId: 'r1',
        issues: [{ path: ['lines', 0, 'itemId'], code: 'invalid', message: 'This item cannot be sold' }] }) }));
    await save.click();
    await expectFocused(page, 'Item');
  });
}

test('the first invalid field in page order gets the cursor, not the first registered', async ({ page }) => {
  await page.goto('/sales/quotes/new');
  const customer = page.getByRole('combobox', { name: 'Customer' });
  await customer.fill(CUSTOMER);
  await page.getByRole('option', { name: CUSTOMER }).first().click();
  // An empty note, added after line 1 was drawn and then moved above it: its box is registered last but sits higher.
  await page.getByRole('button', { name: 'Add a note', exact: true }).click();
  await page.getByRole('button', { name: 'Move note 1 up', exact: true }).click();
  await page.getByRole('button', { name: 'Save the quote', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Note', exact: true })).toBeFocused();
});

// Firefox marks a half-typed date as bad only once the cursor has left the box, so Enter posted the default date (RAD-269).
test('half a due date then Enter is refused on the box, not posted on the default date', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit’s date box here is a plain text box, so half a date is refused as not a date');
  let saves = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/sales/quick-bills')) saves += 1; });
  await page.goto('/sales/invoices/new-items');
  await page.getByRole('combobox', { name: 'Customer', exact: true }).fill(CUSTOMER);
  await page.getByRole('option', { name: CUSTOMER, exact: true }).click();
  await page.getByLabel('Goods leave from').selectOption({ label: `Focus store ${u}` });
  await page.getByRole('searchbox', { name: 'Search or scan' }).fill(`FP-${u}`);
  await page.getByRole('button', { name: new RegExp(`^${ITEM} FP-`) }).click();
  await page.getByRole('group', { name: ITEM }).getByLabel('Rate before GST').fill('100');
  await expect(page.getByRole('button', { name: 'Save the invoice', exact: true })).toBeEnabled();
  await page.getByLabel('Due date').pressSequentially('1');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Type the whole date, or leave the box empty.')).toBeVisible();
  await expect(page.getByLabel('Due date')).toBeFocused();
  expect(saves).toBe(0);
  // A save refused with only the form's message leaves the cursor where Enter was pressed.
  await page.route('**/api/sales/quick-bills', (route) => route.fulfill({ status: 422, contentType: 'application/json',
    body: JSON.stringify({ code: 'validation_failed', message: 'Refused', requestId: 'r1', issues: [] }) }));
  await page.getByLabel('Due date').fill(indiaDate(new Date()));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Refused' })).toBeVisible();
  await expect(page.getByLabel('Due date')).toBeFocused();
});

// Three faults in the shared picker (RAD-277).
test('one match left after typing on is highlighted, and Enter picks it', async ({ page }) => {
  await page.goto('/kit');
  await page.waitForFunction(() => Object.keys(document.querySelector('form') ?? {}).some((k) => k.startsWith('__reactFiber')));
  const box = page.getByRole('combobox', { name: 'Party' });
  const options = page.getByRole('listbox', { name: 'Suggestions' }).getByRole('option');
  await box.fill('Asha');
  await expect(options).toHaveCount(20);
  await box.fill('Asha Traders 2002');
  await expect(options).toHaveCount(1);
  await expect(options).toHaveAttribute('data-selected', 'true');
  await expect(page.locator('output[aria-label="Chosen"]')).toHaveText('');
  await page.keyboard.press('Enter');
  await expect(page.locator('output[aria-label="Chosen"]')).toHaveText('Asha Traders 2002');
});

test('late results of the box you left neither take the cursor nor close the next list', async ({ page }) => {
  await page.goto('/sales/quotes/new');
  await page.route(/\/api\/parties\/find/, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  const customer = page.getByRole('combobox', { name: 'Customer' });
  const item = page.getByRole('group', { name: /^Line 1\b/ }).getByRole('combobox', { name: 'Item' });
  const late = page.waitForResponse(/\/api\/parties\/find/);
  await customer.fill(CUSTOMER);
  await item.focus();
  await customer.evaluate((el) => el.addEventListener('focus', () => { el.dataset['tookCursor'] = 'yes'; }));
  await page.keyboard.type(ITEM);
  await late;
  await page.waitForTimeout(600); // what it must not do happens after the answer, so there is nothing to wait for
  await expect(customer).not.toHaveAttribute('data-took-cursor');
  await expect(item).toBeFocused();
  await expect(page.getByRole('option', { name: ITEM }).first()).toBeVisible();
});

test('Escape in a dialog closes the picker’s list first, and the next one the dialog', async ({ page }) => {
  await page.goto('/admin/workshop');
  await page.getByRole('button', { name: 'Add a model' }).click();
  const dialog = page.getByRole('dialog');
  const box = dialog.getByRole('combobox', { name: 'Item' });
  await box.fill(ITEM);
  await expect(dialog.getByRole('option', { name: ITEM }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  await expect(box).toHaveValue(ITEM);
  // Closed, Enter picks nothing: the rows are hidden, not gone. Part of the name, so a pick would show.
  const part = ITEM.slice(0, -1);
  await box.fill(part);
  await expect(dialog.getByRole('option', { name: ITEM }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await box.press('Enter');
  await expect(box).toHaveValue(part);
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  // With only "Nothing matches" showing, Escape takes that away and leaves the dialog.
  await box.fill('zzzz');
  await expect(dialog.getByText('Nothing matches “zzzz”')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog.getByText('Nothing matches “zzzz”')).toBeHidden();
  await expect(dialog).toBeVisible();
  await box.fill('');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('Enter before the answer for the new text picks nothing from the old one, then picks the match', async ({ page }) => {
  await page.goto('/sales/quotes/new');
  const item = page.getByRole('group', { name: /^Line 1\b/ }).getByRole('combobox', { name: 'Item' });
  await item.fill(u);
  await expect(page.getByRole('option', { name: `Focus panel ${u}` })).toHaveAttribute('data-selected', 'true');
  await page.route(/\/api\/items\?/, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  await item.fill(ITEM);
  await item.press('Enter');
  await expect(item).toHaveValue(ITEM);
  await expect(item).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('option', { name: `Focus panel ${u}` })).toHaveCount(0);
  await item.press('Enter');
  await expect(item).toHaveAttribute('aria-expanded', 'false');
  await expect(item).toHaveValue(ITEM);
  // It stays closed: no search still on its way, at the route's delay, opens it again.
  await page.waitForTimeout(2500);
  await expect(item).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(item).toHaveValue(ITEM);
});

test('a scan sent while the lookup is slow still adds the scanned item, and only it', async ({ page }) => {
  await page.goto('/sales/invoices/new-items');
  await page.getByLabel('Goods leave from').selectOption({ label: `Focus store ${u}` });
  await page.route(/\/api\/items\?/, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  const box = page.getByRole('searchbox', { name: 'Search or scan' });
  await box.focus();
  await page.keyboard.type(`FP-${u}`);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: ITEM }).getByLabel('Rate before GST')).toBeVisible();
  await expect(page.getByRole('group', { name: `Focus panel ${u}` })).toHaveCount(0);
});

// e2e on #975 with #981: the reopened list lay over the refusal's message.
for (const width of [1280, 320]) {
  test(`typed and not picked, a refusal’s message stays readable above the list, at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 });
    await page.goto('/sales/quotes/new');
    const box = page.getByRole('combobox', { name: 'Customer' });
    await box.fill('Focus');
    await expect(page.getByRole('option', { name: CUSTOMER })).toBeVisible();
    // Enter before there is a match to pick would pick it, so Save by its button.
    await page.getByRole('button', { name: 'Save the quote', exact: true }).click();
    await expectFocused(page, 'Customer');
    await expect(box).toHaveAttribute('aria-expanded', 'true');
    const list = page.getByRole('listbox', { name: 'Suggestions' });
    const clear = () => box.evaluate((el) => {
      const message = document.getElementById(el.getAttribute('aria-describedby')!.split(' ').pop()!)!.getBoundingClientRect();
      const over = el.closest('.kit-picker')!.querySelector('.kit-picker-pop')!.getBoundingClientRect();
      return over.top >= message.bottom - 1 || over.bottom <= message.top + 1;
    });
    await expect.poll(clear).toBe(true);
    // Closed with the cursor still in the box (as after a refusal by Enter from it), the arrow brings it back.
    await box.press('Escape');
    await expect(list).toHaveCount(0);
    await box.press('ArrowDown');
    await expect(list).toBeVisible();
    await expect.poll(clear).toBe(true);
  });
}

test('a search with no match says so without an empty listbox, in light and dark', async ({ page }) => {
  await page.goto('/kit');
  await page.waitForFunction(() => Object.keys(document.querySelector('form') ?? {}).some((k) => k.startsWith('__reactFiber')));
  const box = page.getByRole('combobox', { name: 'Party' });
  await box.fill('zzzz');
  await expect(page.getByText('Nothing matches “zzzz”')).toBeVisible();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  for (const theme of ['light', 'dark'] as const) {
    await showTheme(page, theme);
    await box.focus();
    await box.fill(`zzzz ${theme}`);
    await expect(page.getByText(`Nothing matches “zzzz ${theme}”`)).toBeVisible();
    await expectAccessible(page);
  }
});
