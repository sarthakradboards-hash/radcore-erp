// Test round only, never merged (RAD-278, #1322): the estimate's GST, tabs and payment. Made-up data.
// The Service flow on the jobs board and the job's form (RAD-225; BRD AC-05: "Open a job card for a unit received for repair,
// add a part, close the job and bill it"): a new job takes its customer and its unit from Masters pickers (the customer made
// on the spot), shows on the board, is diagnosed with a part, estimated with the part and the service charge, approved, the
// part fitted from stock, repaired, and billed from the form with a cash payment of the GST total; a second, shorter journey
// closes a job under warranty. The model, the part, its stock, the customer's price list and the service bay are seeded through
// the API, new each run; the service charge is the one the migrations seed.
import { randomBytes, randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { faults, sql } from './o3.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
let api: APIRequestContext;
let partId = '';
// Saving the job before its photo and signatures are checked answers 422 not_ready; the save is retried.
test.use({ expectedStatuses: [403, 404, 409, 422] });

async function send<T>(method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

test.beforeAll(async ({ baseURL }) => {
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Service ${R}` })).email);
  await openYearFor(indiaDate(new Date()));
  // Billing a job takes its service bay from the settings.
  const { id: bay } = await send<{ id: string }>('post', '/stock/locations', { code: `SB${R}`, name: `E2E service bay ${R}`, kind: 'service_bay', partyId: null });
  await send('put', '/settings/service.bay', { value: bay, reason: 'E2E' });
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E service flow ${R}` });
  await send('put', '/gst/rates', { hsn: '998719', effectiveFrom: '2025-04-01', rate: '18', source: 'E2E', note: null, reason: 'E2E' });
  const { id: itemId } = await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-S1`, name: `E2E scooter ${R}`, categoryId, hsn: '8711', unit: 'NOS',
    barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
  const { id: typeId } = await send<{ id: string }>('post', '/service/product-types', { name: `E2E scooter type ${R}` });
  await send('put', `/service/models/${itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
  // A part that fits it, in stock in the parts store the settings name.
  // An HSN of this run's own, at 18%.
  const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
  await send('put', '/gst/rates', { hsn, effectiveFrom: '2025-04-01', rate: '18', source: 'E2E', note: null, reason: 'E2E' });
  partId = (await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-P1`, name: `E2E controller ${R}`, categoryId, hsn, unit: 'NOS', barcode: null,
    serialised: false, hasChassis: false, purchasePrice: null })).id;
  await send('put', `/service/parts/${partId}`, { productTypeId: typeId, warrantyMonths: 6, active: true, fits: [itemId] });
  const { id: store } = await send<{ id: string }>('post', '/stock/locations', { code: `PS${R}`, name: `E2E parts store ${R}`, kind: 'stores', partyId: null });
  await receiveStock([{ itemId: partId, qty: '40', rate: '100.00' }], store, indiaDate(new Date()));
  await send('put', '/settings/service.parts_place', { value: store, reason: 'E2E' });
});
test.afterAll(async () => { await api?.dispose(); });
test.beforeEach(async ({ page }) => { await page.context().addCookies((await api.storageState()).cookies); });


async function sign(page: Page, who: string) {
  const group = page.getByRole('group', { name: who });
  const pad = group.getByRole('img', { name: who });
  // Drawn again if it wasn't taken: "Signature accepted." shows only once the upload is confirmed.
  await expect(async () => {
    await pad.scrollIntoViewIfNeeded();
    const box = (await pad.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 160, box.y + 120, { steps: 6 });
    await page.mouse.up();
    await group.getByRole('button', { name: 'Accept signature' }).click();
    await expect(group.getByText('Signature accepted.')).toBeVisible({ timeout: 5000 });
  }).toPass();
}

/** Opens the board, goes to New job by keyboard, makes the customer from the box, picks the unit and saves; answers the job's number, heading and address. */
async function newJob(page: Page, customer: string, issue: string, warranty: boolean) {
  await page.goto('/workshop/jobs/board');
  await expect(page.getByRole('heading', { level: 1, name: 'Jobs board' })).toBeVisible();
  for (const stage of ['Diagnosis', 'Estimate', 'Repair', 'Ready']) await expect(page.getByRole('heading', { level: 2, name: stage })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expectAccessible(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('link', { name: 'New job' }).focus();
  await page.keyboard.press('Enter');

  // The customer is made in Masters from the box; the unit box lists only the models the workshop services.
  await expect(page.getByRole('heading', { level: 1, name: 'New job' })).toBeVisible();
  const box = page.getByRole('combobox', { name: 'Customer' });
  await box.fill(customer);
  await page.getByRole('option', { name: `Create “${customer}”` }).click();
  await expect(box).toHaveValue(customer);
  const unit = page.getByRole('combobox', { name: 'Unit (model)' });
  await unit.fill(`E2E controller ${R}`);
  // The list's own options: the Product type box beside it has options too.
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(0);
  await unit.fill(`E2E scooter ${R}`);
  await page.getByRole('option', { name: new RegExp(`E2E scooter ${R}`) }).click();
  // The warranty is worked out as the serial is typed; a choice made before the answer would be set back by it.
  const worked = page.waitForResponse(/\/jobs\/device/);
  await page.getByLabel('Serial number').fill(`SN-${randomUUID().slice(0, 6)}`);
  await worked;
  await expect(page.getByLabel('Non-warranty')).toBeChecked();
  await page.getByLabel('What is wrong with it').fill(issue);
  if (warranty) {
    // The serial isn't one of our sales, so this warranty is the desk's own call, with its reason.
    await page.getByLabel('Under warranty').check();
    await page.getByLabel('Why this warranty').fill('E2E goodwill');
  }
  await page.getByLabel('Add a photo').setInputFiles({ name: 'device.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('1 of 3 added')).toBeVisible();
  await sign(page, 'Customer’s signature');
  await sign(page, 'Receiver’s signature');
  // The photo and signatures are checked in the background: saving waits for them.
  await expect(async () => {
    await page.getByRole('button', { name: 'Save and number the job' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /^Job S\d{3,}$/ })).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  const heading = await page.getByRole('heading', { level: 1, name: /^Job S\d{3,}$/ }).innerText();
  return { heading, number: /S\d{3,}/.exec(heading)?.[0] ?? '', url: page.url() };
}

/** The board shows the job in Diagnosis, and its card opens by keyboard. */
async function openFromBoard(page: Page, job: { heading: string; number: string }, customer: string) {
  await page.goto('/workshop/jobs/board');
  const card = page.getByRole('region', { name: 'Diagnosis' }).getByRole('listitem').filter({ hasText: job.number });
  await expect(card).toContainText(customer);
  await card.getByRole('link', { name: job.number }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: job.heading })).toBeVisible();
  await expectAccessible(page);
}

async function diagnose(page: Page) {
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await page.getByRole('textbox', { name: 'Diagnosis', exact: true }).fill('Controller burnt');
  await page.getByRole('button', { name: 'Submit diagnosis' }).click();
  // The estimate is what comes next, so its tab opens (W6); the diagnosis stays on its own.
  await expect(page.getByRole('tab', { name: 'Estimate' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await expect(page.getByText(/Diagnosed on/)).toBeVisible();
}

/** A price list of the customer's own with a rate for the part and the service charge, approved by the owner (as the sales flow does). */
async function priceList(browser: Browser, baseURL: string, customer: string, jobUrl: string, part = '200', service = '300') {
  const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
  const party = ((await (await api.post('/api/parties/find', { data: { filter: { search: customer }, limit: 10 }, headers: { origin: new URL(baseURL).origin } })).json()) as { items: { id: string }[] }).items[0]!;
  const jobId = jobUrl.split('/').pop()!;
  const charge = ((await (await api.get(`/api/jobs/${jobId}/estimate?input=${q({ id: jobId })}`)).json()) as { charges: { itemId: string }[] }).charges[0]!;
  const list = await send<{ id: string; draftId: string }>('post', '/price-lists', { name: `E2E service list ${randomUUID().slice(0, 6)}`, taxInclusive: false });
  await send('put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: partId, rate: part }, { itemId: charge.itemId, rate: service }] });
  await send('post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL });
  try {
    const o = owner.request;
    const send2 = async (method: 'post' | 'put', path: string, data: unknown) => {
      const res = await o[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL).origin } });
      expect(res.status(), await res.text()).toBe(200);
    };
    const pending = (await (await o.get(`/api/approvals/price-list?input=${q({ filter: {}, limit: 100 })}`)).json()) as { items: { id: string; recordId: string }[] };
    const request = pending.items.find((p) => p.recordId === list.draftId)!.id;
    const { versionHash } = (await (await o.get(`/api/approvals/price-list/${request}?input=${q({ id: request })}`)).json()) as { versionHash: string };
    await send2('post', `/approvals/price-list/${request}/decision`, { id: request, decision: 'approve', versionHash });
  } finally {
    await owner.close();
  }
  await send('put', `/sales/party-price-lists/${party.id}`, { partyId: party.id, priceListId: list.id, reason: 'E2E: price list' });
}

const say = (what: string, v: unknown) => console.log(`OC9 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const PART = `E2E controller ${R}`, tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
test.describe.configure({ timeout: 240_000 });
const withGst = async (page: Page) => { const line = page.getByText(/^Total with GST/); await expect(line).toHaveCount(1); return (await line.innerText()).replace(/[^0-9.]/g, ''); };
async function pick(page: Page, count: string) { await tab(page, 'Parts').click(); await page.getByLabel(`Quantity of ${PART}`).fill(count); await page.getByLabel(`Quantity of ${PART}`).press('Enter'); await expect(page.getByRole('heading', { name: 'Parts picked' }).locator('xpath=following-sibling::ul[1]')).toContainText(`× ${count}`); }
async function small(page: Page, what: string) { for (const width of [320, 390]) { await page.setViewportSize({ width, height: 740 }); await page.waitForTimeout(250); say(`${what} at ${String(width)}, faults`, await faults(page)); } await expectAccessible(page); await page.emulateMedia({ colorScheme: 'dark' }); await expectAccessible(page); await page.emulateMedia({ colorScheme: 'light' }); await page.setViewportSize({ width: 1280, height: 800 }); }
/** Where a plain load leaves the reader: the tab open, what has the keyboard, and how far down. */
async function opened(page: Page, what: string) {
  await page.setViewportSize({ width: 360, height: 740 }); await page.reload(); await expect(page.getByRole('heading', { level: 1, name: /^Job S/ })).toBeVisible(); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);
  const at = { tab: await page.locator('.record-tabs [aria-selected="true"]').innerText(), focus: await page.evaluate(() => `${document.activeElement?.tagName ?? ''} ${(document.activeElement?.textContent ?? '').slice(0, 30)}`.trim().slice(0, 40)), down: await page.evaluate(() => Math.round(window.scrollY)) };
  say(`opens at ${what}`, at); expect.soft(at.down, `${what}: a load starts at the top`).toBeLessThan(5); expect.soft(at.focus.startsWith('BUTTON'), `${what}: a load leaves the keyboard alone`).toBe(false); await page.setViewportSize({ width: 1280, height: 800 }); return at.tab;
}

test('one total from typing to the invoice, paid by UPI', async ({ page, browser, baseURL }) => {
  const customer = `Gst ${R}`, job = await newJob(page, customer, `Gst ${R}`, false), id = job.url.split('/').pop()!; await openFromBoard(page, job, customer); await diagnose(page);
  // W4: the Estimate tab was open before the part was picked.
  await tab(page, 'Estimate').click(); await expect(page.getByRole('tabpanel')).not.toContainText(PART);
  await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByRole('tabpanel').getByRole('alert')).toBeVisible(); say('sent with no lines', await page.getByRole('tabpanel').getByRole('alert').innerText());
  await pick(page, '3'); await tab(page, 'Estimate').click(); await expect(page.getByLabel(`Rate of ${PART}`)).toBeVisible(); await expect.soft(page.getByText('No list price: type the rate.')).toBeVisible(); await expect.soft(page.getByLabel(`Rate of ${PART}`)).toHaveValue('');
  await page.getByRole('button', { name: 'Send estimate' }).click(); await page.waitForTimeout(500); say('sent with a blank rate', await page.getByRole('tabpanel').locator('.kit-field-error, [role=alert]').allInnerTexts());
  for (const zero of ['0', '0.00']) { await page.getByLabel(`Rate of ${PART}`).fill(zero); await page.getByRole('button', { name: 'Send estimate' }).click(); await expect.soft(page.getByText('The estimate comes to nothing: give its lines a rate.')).toBeVisible(); }
  const lines = [{ kind: 'part', itemId: partId, count: 3, rate: '0' }]; await send('put', `/jobs/${id}/estimate`, { id, lines }); const r = await api.post(`/api/jobs/${id}/estimate/send`, { data: { id }, headers: { 'idempotency-key': randomUUID() } }); say('the server, sending nothing', { status: r.status(), said: (await r.text()).slice(0, 160) }); expect.soft(r.status()).toBeGreaterThanOrEqual(400);
  await page.reload(); await expect(tab(page, 'Estimate')).toHaveAttribute('aria-selected', 'true'); await page.getByLabel(`Rate of ${PART}`).fill('123.45'); await expect.poll(() => withGst(page), { timeout: 10_000 }).toMatch(/^43[67]\.\d\d$/); const one = await withGst(page);
  await page.getByLabel('Add a service').selectOption({ index: 1 }); await page.getByRole('button', { name: 'Add service line' }).click(); await page.getByLabel(/^Rate of /).last().fill('333.33'); await expect.poll(async () => await page.getByText(/^Total with GST/).count() === 1 ? await withGst(page) : one, { timeout: 10_000 }).not.toBe(one);
  await page.waitForLoadState('networkidle'); const typed = await withGst(page); say('while typing', { one, typed, all: await page.getByRole('tabpanel').getByText(/Total|GST|Round off/).allInnerTexts() }); await small(page, 'the estimate, typing');
  await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText(/^Version \d+ sent: waiting for the customer\.$/)).toBeVisible(); const sent = await withGst(page); await expect.soft(page.getByLabel(/^Reason/)).toHaveCount(0); await page.getByLabel('Answer', { exact: true }).selectOption('declined'); await expect.soft(page.getByLabel(/^Reason/)).toBeVisible(); await page.getByLabel('Answer', { exact: true }).selectOption('approved'); await small(page, 'the estimate, sent'); expect.soft(await opened(page, 'approval')).toBe('Estimate');
  await page.getByRole('button', { name: 'Make a tracking link' }).click(); const address = await page.getByLabel('Tracking link').inputValue(), ctx = await browser.newContext({ baseURL: baseURL! }), seen = await ctx.newPage(); await seen.goto(address); const link = await withGst(seen); say('the customer\u2019s link', await seen.getByText(/^Total|^GST|^Round off/).allInnerTexts()); await small(seen, 'the customer\u2019s link'); await ctx.close();
  await page.reload(); const answered = page.waitForResponse((x) => x.url().endsWith('/estimate/answer')); await page.getByRole('button', { name: 'Record answer' }).click(); await answered; await expect(tab(page, 'Parts')).toBeVisible(); expect.soft(await opened(page, 'repair')).toBe('Parts');
  await priceList(browser, baseURL!, customer, job.url, '123.45', '333.33'); await page.getByRole('button', { name: `Fit ${PART}` }).click(); await expect(page.getByText('Fitted and issued from stock.').first()).toBeVisible(); await page.getByRole('button', { name: 'Repair done' }).click(); await page.getByRole('button', { name: 'Create invoice' }).click();
  const d = page.getByRole('dialog', { name: 'Create invoice' }); const due = await d.getByLabel('Amount').inputValue(), ways = await d.getByLabel('Payment now').locator('option').allInnerTexts(); say('ways to pay', ways); expect.soft(ways).toContain('UPI'); await d.getByLabel('Payment now').selectOption('upi'); const into = d.getByLabel('Paid into'); await expect.poll(() => into.locator('option').count()).toBeGreaterThan(1); say('paid into', await into.locator('option').allInnerTexts());
  if (await into.inputValue() === '') { await d.getByRole('button', { name: 'Create invoice' }).click(); await page.waitForTimeout(400); await expect(d).toBeVisible(); say('no account chosen', await d.locator('.kit-field-error').allInnerTexts()); } await small(page, 'paying by UPI'); await into.selectOption({ index: 1 }); await d.getByLabel('UPI reference').fill(`UTR${R}`); await d.getByRole('button', { name: 'Create invoice' }).click(); await expect(page.getByText(/Invoice .* made and the job handed back/).first()).toBeVisible();
  await page.getByRole('link', { name: /^Invoice / }).click(); await expect(page).toHaveURL(/\/sales\/invoices\/[0-9a-f-]+$/); await expect(page.getByText(new RegExp(typed.replace('.', '\\.'))).first()).toBeVisible(); say('totals', { typed, sent, link, due }); expect.soft([sent, link, due], 'one total throughout').toEqual([typed, typed, typed]); say('the invoice', (await page.locator('#main').innerText()).split('\n').filter((x) => /total|paid|due|UTR|balance/i.test(x)).slice(0, 14));
});

test('the job opens on its stage, a listed part has its rate, and warranty costs nothing', async ({ page, browser, baseURL }) => {
  const customer = `Tabs ${R}`, job = await newJob(page, customer, `Tabs ${R}`, false); await priceList(browser, baseURL!, customer, job.url); await page.goto(job.url); say('tab at diagnosis', await opened(page, 'diagnosis')); await pick(page, '1');
  await tab(page, 'Diagnosis').click(); await page.getByRole('textbox', { name: 'Diagnosis', exact: true }).fill('Burnt'); await page.getByRole('button', { name: 'Submit diagnosis' }).focus(); await page.keyboard.press('Enter'); await expect(tab(page, 'Estimate')).toHaveAttribute('aria-selected', 'true'); await page.waitForTimeout(500); say('after submitting by keyboard, focus', await page.evaluate(() => `${document.activeElement?.tagName ?? ''} ${(document.activeElement?.textContent ?? '').slice(0, 40)}`));
  await expect.soft(page.getByLabel(`Rate of ${PART}`)).toHaveValue(/^200(\.0+)?$/); await expect.soft(page.getByText('No list price: type the rate.')).toHaveCount(0); await expect.poll(() => withGst(page)).toBe('236.00'); expect.soft(await opened(page, 'estimate')).toBe('Estimate');
  await page.getByLabel(`Rate of ${PART}`).fill('1,200'); await expect.poll(async () => await page.getByText(/^Total with GST/).count() === 1 ? await withGst(page) : '').toBe('1416.00'); await page.getByLabel(`Rate of ${PART}`).fill('12x'); await page.waitForTimeout(800); await expect.soft(page.getByText(/^Total with GST/), 'no stale total').toHaveCount(0);
  // A picked part not on the estimate is offered: taken out, then put back with no rate.
  await page.getByRole('tabpanel').getByRole('button', { name: new RegExp(`(Remove|Delete).*${PART}`) }).click(); await expect(page.getByLabel(`Rate of ${PART}`)).toHaveCount(0); const put = page.getByRole('tabpanel').getByRole('button', { name: new RegExp(PART) }); await expect(put).toHaveCount(1); say('offered again as', await put.innerText()); await put.click(); await expect(page.getByLabel(`Rate of ${PART}`)).toHaveValue('');
  const free = await newJob(page, `Free ${R}`, `Free ${R}`, true); await openFromBoard(page, free, `Free ${R}`); await pick(page, '1'); await diagnose(page); await tab(page, 'Estimate').click(); say('under warranty', await page.getByRole('tabpanel').getByText(/Total|GST|list price/).allInnerTexts()); await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible();
});

test('someone who cannot read money accounts is not led into UPI', async ({ page, browser, baseURL }) => {
  const key = `vk_${R.toLowerCase()}`; await seedRole(key, `E2E desk ${R}`, ['session:read', 'jobs:read', 'jobs:hand_back', 'jobs:work', 'estimates:read', 'estimates:write']);
  const customer = `Desk ${R}`, job = await newJob(page, customer, `Desk ${R}`, false); await priceList(browser, baseURL!, customer, job.url); await openFromBoard(page, job, customer); await diagnose(page); await tab(page, 'Estimate').click(); await page.getByLabel('Add a service').selectOption({ index: 1 }); await page.getByRole('button', { name: 'Add service line' }).click(); await page.getByLabel(/^Rate of /).last().fill('300'); await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible(); await page.getByRole('button', { name: 'Record answer' }).click(); await page.getByRole('button', { name: 'Repair done' }).click(); await expect(page.getByRole('button', { name: 'Create invoice' })).toBeVisible();
  const own = await apiSignIn(baseURL!, (await seedPerson(key, { name: `E2E Desk ${R}` })).email), ctx = await browser.newContext({ baseURL: baseURL!, storageState: await own.storageState() }), p = await ctx.newPage(); await p.goto(job.url); await p.getByRole('button', { name: 'Create invoice' }).click(); const d = p.getByRole('dialog', { name: 'Create invoice' }); await expect(d).toBeVisible(); await p.waitForLoadState('networkidle'); const ways = await d.getByLabel('Payment now').locator('option').allInnerTexts(); say('ways without money accounts', { ways, text: (await d.innerText()).slice(0, 500) }); expect.soft(ways, 'no dead end').not.toContain('UPI'); await ctx.close(); await own.dispose();
});

test('#1320: a technician of their own waits for the part, and a job with no part is not held up', async ({ page, browser, baseURL }) => {
  const header = async (p: Page) => ({ steps: await p.getByRole('main').getByRole('button', { name: /^(Repair done|Not ready: back to repair|Hand back unrepaired|Create invoice)$/ }).evaluateAll((b) => b.map((x) => `${x.textContent ?? ''}${x.getAttribute('aria-disabled') === 'true' ? ' (off)' : ''}`)), said: await p.getByText(/Fit these parts first|parts on the estimate aren/).allInnerTexts() });
  const charge = async () => { await page.getByLabel('Add a service').selectOption({ index: 1 }); await page.getByRole('button', { name: 'Add service line' }).click(); await page.getByLabel(/^Rate of /).last().fill('300'); await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible(); const a = page.waitForResponse((x) => x.url().endsWith('/estimate/answer')); await page.getByRole('button', { name: 'Record answer' }).click(); await a; await expect(page.getByRole('button', { name: 'Repair done' })).toBeVisible(); };
  const job = await newJob(page, `Tech ${R}`, `Tech ${R}`, false), id = job.url.split('/').pop()!; await priceList(browser, baseURL!, `Tech ${R}`, job.url); await openFromBoard(page, job, `Tech ${R}`); await pick(page, '1'); await diagnose(page); await tab(page, 'Estimate').click(); await charge();
  const who = await seedPerson('technician', { name: `E2E Tech ${R}` }), user = String((await sql('select id from radcore.users where email = $1', [who.email]))[0]!['id']); await sql('update radcore.jobs set technician_id = $2 where id = $1', [id, `user:${user}`]);
  const own = await apiSignIn(baseURL!, who.email), ctx = await browser.newContext({ baseURL: baseURL!, storageState: await own.storageState() }), p = await ctx.newPage(); await p.goto(job.url); await expect(p.getByText(`Fit these parts first: ${PART}.`)).toBeVisible(); await expect.soft(p.getByRole('button', { name: 'Repair done' })).toBeDisabled(); say('technician, in repair', await header(p));
  await sql("update radcore.jobs set status = 'ready', outcome = 'repaired' where id = $1", [id]); await p.reload(); await expect(p.getByText(/parts on the estimate aren/)).toBeVisible(); say('technician, stuck at ready', await header(p)); await p.getByRole('button', { name: 'Not ready: back to repair' }).click(); await p.getByRole('dialog').getByLabel('Reason').fill('Not fitted'); await p.getByRole('dialog').getByRole('button', { name: 'Back to repair' }).click(); await expect(p.getByRole('dialog')).toHaveCount(0);
  await tab(p, 'Parts').click(); await p.getByRole('button', { name: `Fit ${PART}` }).click(); await expect(p.getByText('Fitted and issued from stock.').first()).toBeVisible(); await p.getByRole('button', { name: 'Repair done' }).click(); await expect(p.getByText('Repair done: ready for pickup.').first()).toBeVisible(); say('technician, ready', await header(p)); await ctx.close(); await own.dispose();
  const plain = await newJob(page, `Plain ${R}`, `No part ${R}`, false); await openFromBoard(page, plain, `Plain ${R}`); await diagnose(page); await tab(page, 'Estimate').click(); await charge(); say('no part, in repair', await header(page)); await page.getByRole('button', { name: 'Repair done' }).click(); await expect(page.getByText('Repair done: ready for pickup.').first()).toBeVisible();
});
