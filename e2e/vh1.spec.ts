// Test round only, never merged (RAD-278, #1320): Repair done waits for the estimate's parts. Made-up data.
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
import { inMore, more } from './more.ts';
import { faults, sql } from './o3.ts';
import { apiSignIn, seedPerson, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
let api: APIRequestContext;
let partId = '';
// Saving the job before its photo and signatures are checked answers 422 not_ready; the save is retried.
test.use({ expectedStatuses: [404, 409, 422] });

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
  await expect(page.getByText(/Diagnosed on/)).toBeVisible();
}

/** The estimate's service line, sent and approved by phone: the job goes to Repair. */
async function approve(page: Page, rate: string | null) {
  await page.getByRole('tab', { name: 'Estimate' }).click();
  await page.getByLabel('Add a service').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Add service line' }).click();
  // The service line is the last one; the part above it already has its list rate.
  if (rate !== null) await page.getByLabel(/^Rate of /).last().fill(rate);
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible();
  const answered = page.waitForResponse((r) => r.url().endsWith('/estimate/answer') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Record answer' }).click();
  await answered;
  await expect(page.getByText('Repair', { exact: true }).first()).toBeVisible();
}

/** A price list of the customer's own with a rate for the part and the service charge, approved by the owner (as the sales flow does). */
async function priceList(browser: Browser, baseURL: string, customer: string, jobUrl: string) {
  const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
  const party = ((await (await api.post('/api/parties/find', { data: { filter: { search: customer }, limit: 10 }, headers: { origin: new URL(baseURL).origin } })).json()) as { items: { id: string }[] }).items[0]!;
  const jobId = jobUrl.split('/').pop()!;
  const charge = ((await (await api.get(`/api/jobs/${jobId}/estimate?input=${q({ id: jobId })}`)).json()) as { charges: { itemId: string }[] }).charges[0]!;
  const list = await send<{ id: string; draftId: string }>('post', '/price-lists', { name: `E2E service list ${randomUUID().slice(0, 6)}`, taxInclusive: false });
  await send('put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: partId, rate: '200' }, { itemId: charge.itemId, rate: '300' }] });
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

const say = (what: string, v: unknown) => console.log(`OC7 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const PART = `E2E controller ${R}`, q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
test.describe.configure({ timeout: 240_000 });
/** The header's words and steps, as a person reads them. */
const header = async (page: Page) => ({ steps: await page.getByRole('main').getByRole('button', { name: /^(Repair done|Not ready: back to repair|Hand back unrepaired|Create invoice)$/ }).evaluateAll((b) => b.map((x) => `${x.textContent ?? ''}${x.getAttribute('aria-disabled') === 'true' ? ' (off)' : ''}${x.className.includes('primary') ? ' (main)' : ''}`)), said: await page.getByText(/Fit these parts first|parts on the estimate aren/).allInnerTexts(), alerts: (await page.getByRole('alert').allInnerTexts()).filter((x) => x !== '') });
async function inRepair(page: Page, browser: Browser, baseURL: string, customer: string, issue: string, count = '1') {
  const job = await newJob(page, customer, issue, false); await priceList(browser, baseURL, customer, job.url); await openFromBoard(page, job, customer);
  await page.getByRole('tab', { name: 'Parts' }).click(); await page.getByLabel(`Quantity of ${PART}`).fill(count); await page.getByLabel(`Quantity of ${PART}`).press('Enter'); await expect(page.getByRole('heading', { name: 'Parts picked' }).locator('xpath=following-sibling::ul[1]')).toContainText(`× ${count}`);
  await diagnose(page); await approve(page, '300'); return { ...job, id: job.url.split('/').pop()! };
}
async function small(page: Page, what: string) { for (const width of [320, 390]) { await page.setViewportSize({ width, height: 740 }); await page.waitForTimeout(250); say(`${what} at ${String(width)}, faults`, await faults(page)); } await expectAccessible(page); await page.emulateMedia({ colorScheme: 'dark' }); await expectAccessible(page); await page.emulateMedia({ colorScheme: 'light' }); await page.setViewportSize({ width: 1280, height: 800 }); }
const fit = async (page: Page) => { await page.getByRole('tab', { name: 'Parts' }).click(); await page.getByRole('button', { name: `Fit ${PART}` }).click(); await expect(page.getByText('Fitted and issued from stock.').first()).toBeVisible(); };

test('Repair done waits for the part; a job stuck at Ready goes back, is fitted and billed', async ({ page, browser, baseURL }) => {
  const job = await inRepair(page, browser, baseURL!, `Wait ${R}`, `Waits ${R}`, '2'), done = page.getByRole('button', { name: 'Repair done' });
  await expect(page.getByText(`Fit these parts first: ${PART}.`)).toBeVisible(); await expect.soft(done).toBeDisabled(); say('in repair, not fitted', await header(page)); await small(page, 'in repair');
  const asked: string[] = []; page.on('request', (r) => { if (r.url().includes('/repair-done')) asked.push(r.url()); }); await done.click({ force: true }); await page.waitForTimeout(600); expect.soft(asked, 'a press sends nothing').toEqual([]);
  const r = await api.post(`/api/jobs/${job.id}/repair-done`, { data: { id: job.id }, headers: { 'idempotency-key': randomUUID() } }); say('the server', { status: r.status(), said: (await r.text()).slice(0, 220) }); expect.soft([409, 422]).toContain(r.status());
  await page.getByRole('tab', { name: 'Estimate' }).click(); say('the Estimate tab in repair', { text: (await page.getByRole('tabpanel').innerText()).slice(0, 300), buttons: await page.getByRole('tabpanel').getByRole('button').allInnerTexts() });
  // A job that got to Ready before this check: as the old version left it.
  await sql("update radcore.jobs set status = 'ready', outcome = 'repaired' where id = $1", [job.id]); await page.reload(); await expect(page.getByText(/parts on the estimate aren/)).toBeVisible(); say('stuck at ready', await header(page)); await small(page, 'stuck at ready');
  if (await more(page).count() > 0) { await more(page).click(); const items = await page.getByRole('menuitem').allInnerTexts(); say('More', items); expect.soft(items.filter((x) => x.includes('back to repair')), 'not in More as well').toEqual([]); await page.keyboard.press('Escape'); }
  const bill = page.getByRole('dialog', { name: 'Create invoice' }); await expect.soft(page.getByRole('button', { name: 'Create invoice' }), 'no invoice while a part is unfitted').toHaveCount(0);
  const b = await api.post(`/api/jobs/${job.id}/hand-back`, { data: { id: job.id, businessDate: indiaDate(new Date()), payments: [] }, headers: { 'idempotency-key': randomUUID() } }), words = await b.text(); say('the server, billing while stuck', { status: b.status(), said: words.slice(0, 220) }); expect.soft(words).toContain('parts_not_fitted'); expect.soft(words + (await header(page)).said.join(' ')).not.toMatch(/change the estimate/i);
  await page.getByRole('button', { name: 'Not ready: back to repair' }).click(); const ask = page.getByRole('dialog'); await expectAccessible(page); await ask.getByRole('button', { name: 'Back to repair' }).click(); say('no reason given', await ask.getByText(/./).allInnerTexts().then((x) => x.slice(-6))); await expect(ask).toBeVisible(); await ask.getByLabel('Reason').fill('The part was never fitted'); await ask.getByRole('button', { name: 'Back to repair' }).click(); await expect(ask).toHaveCount(0); await expect(page.getByText(`Fit these parts first: ${PART}.`)).toBeVisible();
  await fit(page); await expect(page.getByText(/Fit these parts first/)).toHaveCount(0); say('fitted', await header(page)); await done.click(); await expect(page.getByText('Repair done: ready for pickup.').first()).toBeVisible(); say('ready', await header(page)); await inMore(page, 'Not ready: back to repair'); await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Create invoice' }).click(); await expect(bill.getByLabel('Amount')).toHaveValue('826.00'); await bill.getByRole('button', { name: 'Create invoice' }).click(); await expect(page.getByText(/Invoice .* made and the job handed back/).first()).toBeVisible();
});

test('a technician of their own sees the same, and a job with no part is not held up', async ({ page, browser, baseURL }) => {
  const job = await inRepair(page, browser, baseURL!, `Tech ${R}`, `Tech ${R}`); const who = await seedPerson('technician', { name: `E2E Tech ${R}` }); const id = String((await sql('select id from radcore.users where email = $1', [who.email]))[0]!['id']);
  await sql('update radcore.jobs set technician_id = $2 where id = $1', [job.id, id]); const own = await apiSignIn(baseURL!, who.email), ctx = await browser.newContext({ baseURL: baseURL!, storageState: await own.storageState() }), p = await ctx.newPage(); await p.goto(job.url);
  await expect(p.getByText(`Fit these parts first: ${PART}.`)).toBeVisible(); say('technician, in repair', await header(p)); await sql("update radcore.jobs set status = 'ready', outcome = 'repaired' where id = $1", [job.id]); await p.reload(); await expect(p.getByText(/parts on the estimate aren/)).toBeVisible(); say('technician, stuck at ready', await header(p));
  await p.getByRole('button', { name: 'Not ready: back to repair' }).click(); await p.getByRole('dialog').getByLabel('Reason').fill('Not fitted'); await p.getByRole('dialog').getByRole('button', { name: 'Back to repair' }).click(); await fit(p); await p.getByRole('button', { name: 'Repair done' }).click(); await expect(p.getByText('Repair done: ready for pickup.').first()).toBeVisible(); await ctx.close(); await own.dispose();
  const plain = await newJob(page, `Plain ${R}`, `No part ${R}`, false); await priceList(browser, baseURL!, `Plain ${R}`, plain.url); await openFromBoard(page, plain, `Plain ${R}`); await diagnose(page); await approve(page, '300'); say('no part, in repair', await header(page)); await page.getByRole('button', { name: 'Repair done' }).click(); await expect(page.getByText('Repair done: ready for pickup.').first()).toBeVisible();
});

test('a job not worth repairing after an approved estimate is not sent back to repair', async ({ page, browser, baseURL }) => {
  const job = await inRepair(page, browser, baseURL!, `Worth ${R}`, `Not worth ${R}`);
  await inMore(page, 'Cancel job'); await page.getByRole('dialog').getByLabel('Reason').fill('Customer away'); await page.getByRole('dialog').getByRole('button', { name: 'Cancel job' }).click(); await expect(page.getByText('Job cancelled.').first()).toBeAttached(); await inMore(page, 'Reopen job'); await page.getByRole('dialog').getByLabel('Reason').fill('Back again'); await page.getByRole('dialog').getByRole('button', { name: 'Reopen' }).click(); await expect(page.getByText('Job reopened.').first()).toBeAttached();
  const r = await api.post(`/api/jobs/${job.id}/not-worth-repairing`, { data: { id: job.id, reason: 'Too old' }, headers: { 'idempotency-key': randomUUID() } }); expect(r.status(), await r.text()).toBe(200); await page.reload(); await expect(page.getByRole('button', { name: 'Hand back unrepaired' })).toBeVisible(); await page.waitForLoadState('networkidle'); const h = await header(page); say('not worth repairing', h); expect.soft(h.said, 'no parts asked for').toEqual([]); expect.soft(h.steps).toEqual(['Hand back unrepaired (main)']); void q;
});
