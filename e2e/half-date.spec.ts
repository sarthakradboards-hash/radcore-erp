// A half-typed date gives its value as empty, which used to save as no date, or as the default one. Every kit Form now
// refuses it on the box, by button and by Enter (RAD-277).
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { inMore } from './more.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const phone = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
let order = '';
let quote = '';
let lead = '';
let project = '';

async function post<T>(request: APIRequestContext, baseURL: string, path: string, data: unknown): Promise<T> {
  const res = await request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: baseURL } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    const today = indiaDate(new Date());
    await openYearFor(today);
    const { id: categoryId } = await post<{ id: string }>(r, baseURL!, '/item-categories', { name: `Date goods ${u}` });
    const { id: itemId } = await post<{ id: string }>(r, baseURL!, '/items', { sku: `HD-${u}`, name: `Date part ${u}`, categoryId, hsn: '9503', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' });
    const party = async (name: string, kind: string) => (await post<{ id: string }>(r, baseURL!, '/parties', { name, kinds: [kind], gstin: null, pan: null,
      composition: false, stateCode: '27', phone: null, email: null, addressLine1: `${u} Road`, addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    const lines = [{ itemId, qty: '1', rate: '100' }];
    order = (await post<{ id: string }>(r, baseURL!, '/purchasing/orders', { supplierId: await party(`Date supplier ${u}`, 'supplier'), businessDate: today,
      expectedBy: null, notes: null, lines, texts: [] })).id;
    quote = (await post<{ id: string }>(r, baseURL!, '/sales/quotes', { partyId: await party(`Date customer ${u}`, 'customer'), businessDate: today,
      validUntil: null, notes: null, lines: [{ ...lines[0], discountPercent: '0' }] })).id;
    lead = (await post<{ id: string }>(r, baseURL!, '/leads', { phone: phone(), name: `Date lead ${u}`, source: 'manual' })).id;
    project = `Date project ${u}`;
  } finally {
    await admin.close();
  }
});

/** One digit in the box, then the button or Enter: refused on the box, which keeps the cursor. */
async function refusesHalf(page: Page, label: string, press: string | 'Enter') {
  const box = page.getByLabel(label, { exact: true });
  await expect(box).toBeEnabled(); // until the form is ready a key press is lost
  await box.pressSequentially('1');
  if (press === 'Enter') await page.keyboard.press('Enter');
  else await page.getByRole('button', { name: press, exact: true }).click();
  await expect(box).toHaveAccessibleDescription(/Type the whole date, or leave the box empty\./);
  await expect(box).toBeFocused();
}

/** The kit's cursor goes to the first field at fault, so the party above the date is picked first. */
async function pick(page: Page, label: string, name: string) {
  await page.getByRole('combobox', { name: label, exact: true }).fill(name);
  await page.getByRole('option', { name, exact: true }).click();
}

/** Real keys: WebKit's fill('') leaves a half-typed date, its value being empty already. */
const clear = (page: Page, label: string) => page.getByLabel(label, { exact: true }).press('Backspace');

/** The writes a page sends to an address. */
function writes(page: Page, path: RegExp) {
  const sent: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && path.test(r.url())) sent.push(r.url()); });
  return sent;
}

test('a new and an edited purchase order refuse half an Expected by', async ({ page }) => {
  // An order isn't saved until its supplier is read, so wait for that before pressing.
  const supplierRead = () => page.waitForResponse((r) => r.url().includes('/api/parties/') && r.request().method() === 'GET' && r.ok());
  await page.goto('/purchases/orders/new');
  let read = supplierRead();
  await pick(page, 'Supplier', `Date supplier ${u}`);
  await read;
  await refusesHalf(page, 'Expected by', 'Save the draft');
  read = supplierRead();
  await page.goto(`/purchases/orders/${order}/edit`);
  await read;
  const sent = writes(page, /\/api\/purchasing\//);
  await expect(page.getByRole('button', { name: 'Save the draft', exact: true })).toBeEnabled();
  await refusesHalf(page, 'Expected by', 'Enter');
  expect(sent).toEqual([]);
});

test('a new and an edited quote refuse half a Valid until, and an emptied one saves', async ({ page }) => {
  await page.goto('/sales/quotes/new');
  await pick(page, 'Customer', `Date customer ${u}`);
  await refusesHalf(page, 'Valid until', 'Enter');
  await page.goto(`/sales/quotes/${quote}/edit`);
  const sent = writes(page, /\/api\/sales\/quotes/);
  await refusesHalf(page, 'Valid until', 'Save the quote');
  expect(sent).toEqual([]);
  await clear(page, 'Valid until');
  await page.getByRole('button', { name: 'Save the quote', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/sales/quotes/${quote}$`));
});

test('a walk-in’s half follow-up date is not saved as the default date', async ({ page }) => {
  await page.goto('/crm/walk-in');
  const sent = writes(page, /\/api\/leads/);
  await page.getByLabel('Phone number').fill(phone());
  await page.getByLabel('Name', { exact: true }).fill(`Date walk-in ${u}`);
  await refusesHalf(page, 'Follow up on', 'Enter');
  await refusesHalf(page, 'Follow up on', 'Save the visit');
  expect(sent).toEqual([]);
});

test('a lead’s follow-up and details refuse half a date', async ({ page }) => {
  await page.goto(`/crm/leads/${lead}`);
  const sent = writes(page, /\/api\/leads/);
  await page.getByRole('button', { name: 'Record a follow-up', exact: true }).click();
  await refusesHalf(page, 'Next follow-up on', 'Enter');
  await refusesHalf(page, 'Next follow-up on', 'Record it');
  await page.keyboard.press('Escape');
  await inMore(page, 'Edit details');
  // A new lead already has a follow-up date, and one digit over it would still be a whole one.
  await page.getByLabel('Next follow-up', { exact: true }).fill('');
  await refusesHalf(page, 'Next follow-up', 'Enter');
  expect(sent).toEqual([]);
});

test('a new task refuses half a Due on', async ({ page }) => {
  await page.goto('/tasks');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill(project);
  await page.getByRole('dialog').getByRole('button', { name: 'Add project' }).click();
  await page.getByRole('button', { name: 'New task' }).click();
  const sent = writes(page, /\/api\/tasks/);
  await page.getByLabel('Title').fill(`Date task ${u}`);
  await refusesHalf(page, 'Due on', 'Enter');
  await refusesHalf(page, 'Due on', 'Add task');
  expect(sent).toEqual([]);
});

test('a new asset refuses half a Bought on', async ({ page }) => {
  await page.goto('/tasks/assets');
  const sent = writes(page, /\/api\/assets|\/api\/ops/);
  await page.getByRole('button', { name: 'Add an asset' }).click();
  await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill(`Date asset ${u}`);
  await refusesHalf(page, 'Bought on', 'Enter');
  expect(sent).toEqual([]);
});

test('the Journal filter says which date isn’t finished and leaves the list, and empty still means no limit', async ({ page }) => {
  const dated: string[] = [];
  page.on('request', (r) => { if (/\/api\/.*journal/.test(r.url()) && /"(from|to)":/.test(decodeURIComponent(r.url()))) dated.push(r.url()); });
  await page.goto('/accounts/journal');
  await refusesHalf(page, 'From', 'Show');
  await clear(page, 'From');
  await refusesHalf(page, 'To', 'Enter');
  await expect(page.getByLabel('From', { exact: true })).toHaveAccessibleDescription('');
  await clear(page, 'To');
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(page.getByLabel('To', { exact: true })).toHaveAccessibleDescription('');
  expect(dated).toEqual([]);
});

test('a new test ride says a half-typed time is unfinished, not missing', async ({ page }) => {
  await page.goto('/sales/test-rides/new');
  const box = page.getByLabel('When', { exact: true });
  await expect(box).toBeEnabled();
  await box.pressSequentially('1');
  await page.keyboard.press('Enter');
  // The lead above it is at fault too and takes the cursor, so only the box's own words are asked for.
  await expect(box).toHaveAccessibleDescription(/Type the whole date and time\./);
});

// Month boxes (RAD-277). Only Chromium has one: elsewhere it is a text box, which the schema reads as typed.
for (const [name, path, press] of [
  ['a GST return’s month', '/accounts/gst/gstr1', 'Show'],
  ['the month to mark a return filed', '/accounts/gst/filings', 'Mark as filed'],
] as const) {
  test(`half of ${name} is refused on the box`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium');
    await page.goto(path);
    const sent = writes(page, /\/api\/gst\//);
    const box = page.getByLabel('Month', { exact: true });
    await expect(box).toHaveValue(/^\d{4}-\d{2}$/);
    await box.focus();
    await page.keyboard.press('Backspace'); // the month goes, the year stays
    await page.getByRole('button', { name: press, exact: true }).click();
    await expect(box).toHaveAccessibleDescription(/Type both the month and the year\./);
    await expect(box).toBeFocused();
    expect(sent).toEqual([]);
  });
}

test('half a month on Attendance is said on the box, and the table stays', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  await page.goto('/hr/attendance');
  await expect(page.getByRole('table', { name: 'Attendance' })).toBeVisible();
  const box = page.getByLabel('Month');
  await expect(box).toBeEnabled(); // focus() doesn't wait for it
  await box.focus();
  await page.keyboard.press('Backspace'); // the month goes, the year stays
  await expect(box).toHaveAccessibleDescription(/Type both the month and the year\./);
  await expect(page.getByRole('table', { name: 'Attendance' })).toBeVisible();
  await expect(page.getByText('Loading…')).toHaveCount(0);
});

// Firefox and Safari show a plain text box, so a wrong month can be typed whole.
for (const [path, button] of [['/hr/attendance', null], ['/hr/payroll', 'Prepare the month']] as const) {
  test(`a wrong month typed on ${path} is said on the box`, async ({ page, browserName }) => {
    test.skip(browserName === 'chromium');
    await page.goto(path);
    const box = page.getByLabel('Month', { exact: true });
    await box.fill('2026-13');
    await expect(box).toHaveAccessibleDescription(/Type a real month, as YYYY-MM\./);
    if (button !== null) await expect(page.getByRole('button', { name: button })).toBeDisabled();
    await expect(page.getByText('Loading…')).toHaveCount(0);
  });
}

test('half a month on Payroll is said on the box, and Prepare stays off', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium');
  await page.goto('/hr/payroll');
  const box = page.getByLabel('Month', { exact: true });
  await expect(box).toBeEnabled(); // focus() doesn't wait for it
  await box.focus();
  await page.keyboard.press('Backspace'); // the box starts on last month: the month goes, the year stays
  await expect(box).toHaveAccessibleDescription(/Type both the month and the year\./);
  await expect(page.getByRole('button', { name: 'Prepare the month' })).toBeDisabled();
});

