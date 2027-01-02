// Test round only, never merged (RAD-278, #1352): back to the estimate, warnings, the approval's name, no ship-to. Made-up data.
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
import { more } from './more.ts';
import { faults, sql } from './o3.ts';
import { apiSignIn, seedPerson, stateFor } from './people.ts';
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
  // A part whose HSN has no GST rate.
  const bare = await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-P2`, name: `E2E fuse ${R}`, categoryId, hsn: `8535${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
  await send('put', `/service/parts/${bare.id}`, { productTypeId: typeId, warrantyMonths: 6, active: true, fits: [itemId] });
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

const say = (what: string, v: unknown) => console.log(`OCd ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const PART = `E2E controller ${R}`, BARE = `E2E fuse ${R}`, tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }), idOf = (url: string) => url.split('/').pop()!;
const NOLIST = 'No list price: billing this job will need approval.';
test.describe.configure({ timeout: 280_000 });
async function pick(page: Page, count: string, name = PART) { await tab(page, 'Parts').click(); await page.getByLabel(`Quantity of ${name}`).fill(count); await page.getByLabel(`Quantity of ${name}`).press('Enter'); await expect(page.getByRole('heading', { name: 'Parts picked' }).locator('xpath=following-sibling::ul[1]')).toContainText(name); }
async function small(page: Page, what: string) { for (const width of [320, 390]) { await page.setViewportSize({ width, height: 740 }); await page.waitForTimeout(250); say(`${what} at ${String(width)}, faults`, await faults(page)); } await expectAccessible(page); await page.emulateMedia({ colorScheme: 'dark' }); await expectAccessible(page); await page.emulateMedia({ colorScheme: 'light' }); await page.setViewportSize({ width: 1280, height: 800 }); }
const panel = (page: Page) => page.getByRole('tabpanel');
async function service(page: Page) { await page.getByLabel('Add a service').selectOption({ index: 1 }); await page.getByRole('button', { name: 'Add service line' }).click(); await page.getByLabel(/^Rate of /).last().fill('300'); }
async function sendIt(page: Page, version: number) { await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText(`Version ${String(version)} sent: waiting for the customer.`)).toBeVisible(); }
async function answer(page: Page, result: 'approved' | 'declined') { await page.getByLabel('Answer', { exact: true }).selectOption(result); if (result === 'declined') await page.getByLabel(/^Reason/).fill('Too dear'); const a = page.waitForResponse((x) => x.url().endsWith('/estimate/answer')); await page.getByRole('button', { name: 'Record answer' }).click(); expect((await a).status()).toBe(200); }
/** More > Change the estimate, with a reason. */
async function change(page: Page, why: string) { await more(page).click(); await page.getByRole('menuitem', { name: 'Change the estimate' }).click(); const d = page.getByRole('dialog', { name: 'Change the estimate' }); await d.getByLabel('Reason').fill(why); await d.getByRole('button', { name: 'Back to estimate' }).click(); await expect(page.getByText('Back at the estimate.').first()).toBeVisible(); await expect(d).toHaveCount(0); }
const menu = async (p: Page) => { if (await more(p).count() === 0) return []; await more(p).click(); const items = await p.getByRole('menuitem').allInnerTexts(); await p.keyboard.press('Escape'); return items; };
const steps = async (p: Page) => p.getByRole('main').getByRole('button', { name: /^(Repair done|Not ready: back to repair|Hand back unrepaired|Create invoice)$/ }).allInnerTexts();
const status = async (id: string) => String((await sql('select status from radcore.jobs where id = $1', [id]))[0]!['status']);
const versions = async (id: string) => (await sql('select version, status from radcore.estimates where job_id = $1 order by version', [id])).map((r) => `${String(r['version'])} ${String(r['status'])}`);
async function personPage(browser: Browser, baseURL: string, email: string) { const own = await apiSignIn(baseURL, email), ctx = await browser.newContext({ baseURL, storageState: await own.storageState() }); return { p: await ctx.newPage(), own, close: async () => { await ctx.close(); await own.dispose(); } }; }
async function repairing(page: Page, browser: Browser, baseURL: string, who: string) {
  const job = await newJob(page, who, who, false); await priceList(browser, baseURL, who, job.url); await openFromBoard(page, job, who); await pick(page, '1'); await diagnose(page); await tab(page, 'Estimate').click(); await expect(page.getByLabel(`Rate of ${PART}`)).toHaveValue(/^200(\.0+)?$/); await sendIt(page, 1); await answer(page, 'approved'); await expect(page.getByRole('button', { name: 'Repair done' })).toBeVisible(); return { ...job, id: idOf(job.url) };
}

test('back to the estimate with a fitted part, approved again and billed once, with no ship-to', async ({ page, browser, baseURL }) => {
  const job = await repairing(page, browser, baseURL!, `Again ${R}`); expect.soft(await page.getByText(NOLIST).count(), 'listed: no warning').toBe(0);
  await page.goto(job.url); await page.getByRole('button', { name: `Fit ${PART}` }).click(); await expect(page.getByText('Fitted and issued from stock.').first()).toBeVisible();
  await more(page).click(); await page.getByRole('menuitem', { name: 'Change the estimate' }).click(); const d = page.getByRole('dialog', { name: 'Change the estimate' }); say('the dialog', (await d.innerText()).slice(0, 260)); await d.getByRole('button', { name: 'Back to estimate' }).click(); await expect(d.locator('.kit-field-error')).toHaveCount(1); say('with no reason', await d.locator('.kit-field-error').innerText()); await small(page, 'the dialog'); await page.keyboard.press('Escape'); await expect(d).toHaveCount(0); expect(await status(job.id)).toBe('repair');
  await change(page, 'Service needed too'); await page.waitForTimeout(500); say('after going back', { status: await status(job.id), tab: await page.locator('.record-tabs [aria-selected="true"]').innerText(), focus: await page.evaluate(() => `${document.activeElement?.tagName ?? ''} ${(document.activeElement?.textContent ?? '').slice(0, 30)}`), steps: await steps(page), versions: await versions(job.id) }); expect(await status(job.id)).toBe('quote');
  await page.reload(); await expect(tab(page, 'Estimate')).toHaveAttribute('aria-selected', 'true'); await expect.soft(page.getByLabel(`Rate of ${PART}`)).toHaveValue(/^200(\.0+)?$/); await small(page, 'the estimate again');
  // The fitted part can neither leave nor change its quantity.
  await service(page); await page.getByLabel(new RegExp(`Quantity of ${PART}|Count of ${PART}`)).fill('2'); await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText(`${PART} is already fitted: keep it on the estimate, quantity 1`)).toBeVisible(); say('sent with two of a fitted part', { said: await panel(page).getByRole('alert').allInnerTexts(), count: await page.getByLabel(new RegExp(`Quantity of ${PART}|Count of ${PART}`)).inputValue(), lines: await page.getByLabel(/^Rate of /).count() });
  await panel(page).getByRole('button', { name: new RegExp(`(Remove|Delete).*${PART}`) }).click(); await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText(`${PART} is already fitted: keep it on the estimate, quantity 1`)).toBeVisible(); expect(await status(job.id)).toBe('quote');
  const back = panel(page).getByRole('button', { name: `Add part: ${PART}` }); await expect(back).toBeVisible(); await back.click(); await page.getByLabel(`Rate of ${PART}`).fill('200'); await page.waitForTimeout(700); say('the part put back', { count: await page.getByLabel(new RegExp(`Quantity of ${PART}|Count of ${PART}`)).inputValue(), notes: await panel(page).locator('.kit-field-hint').allInnerTexts() });
  // The customer's link: nothing to answer until the new version is sent, then that version.
  await page.getByRole('button', { name: 'Make a tracking link' }).click(); const address = await page.getByLabel('Tracking link').inputValue(), ctx = await browser.newContext({ baseURL: baseURL! }), seen = await ctx.newPage(); await seen.goto(address); await seen.waitForLoadState('networkidle'); say('the link before sending', (await seen.locator('body').innerText()).slice(0, 700)); expect.soft(await seen.getByRole('button', { name: /approve/i }).count(), 'nothing to approve yet').toBe(0);
  await sendIt(page, 2); await seen.reload(); await expect(seen.getByText(/^Total with GST/)).toContainText('590.00'); await expect.soft(seen.getByRole('button', { name: /approve/i }).first()).toBeVisible(); await ctx.close();
  await answer(page, 'approved'); await expect(page.getByRole('button', { name: 'Repair done' })).toBeVisible(); await expect.poll(() => versions(job.id)).toEqual(['1 superseded', '2 approved']); expect(await status(job.id)).toBe('repair');
  await tab(page, 'History').click(); say('history', (await panel(page).innerText()).slice(0, 900)); await page.goto(job.url); await expect.soft(page.getByRole('button', { name: `Fit ${PART}` }), 'not fitted twice').toHaveCount(0);
  await page.getByRole('button', { name: 'Repair done' }).click(); await page.getByRole('button', { name: 'Create invoice' }).click(); const bill = page.getByRole('dialog', { name: 'Create invoice' }); await expect(bill.getByLabel('Amount')).toHaveValue('590.00'); await bill.getByRole('button', { name: 'Create invoice' }).click(); await expect(page.getByText(/Invoice .* made and the job handed back/).first()).toBeVisible();
  await page.getByRole('link', { name: /^Invoice / }).click(); await expect(page.getByText('Place of supply')).toBeVisible(); await expect.soft(page.getByText('Ship to')).toHaveCount(0); await expect.soft(page.getByText(/590\.00/).first()).toBeVisible(); say('the invoice', (await page.locator('#main dl').first().innerText()).slice(0, 500)); await small(page, 'the invoice');
});

test('an unfitted part taken off by its technician’s request, a part on order, and a decline', async ({ page, browser, baseURL }) => {
  const job = await repairing(page, browser, baseURL!, `Off ${R}`); await expect.soft(page.getByText(`Fit these parts first: ${PART}. Fit them on the Parts tab, or change the estimate.`)).toBeVisible();
  const who = await seedPerson('technician', { name: `E2E Tech ${R}` }), user = String((await sql('select id from radcore.users where email = $1', [who.email]))[0]!['id']); await sql('update radcore.jobs set technician_id = $2 where id = $1', [job.id, `user:${user}`]);
  const desk = await personPage(browser, baseURL!, (await seedPerson('counter', { name: `E2E Counter ${R}` })).email); await desk.p.goto(job.url); await expect(desk.p.getByRole('heading', { level: 1, name: job.heading })).toBeVisible(); await desk.p.waitForLoadState('networkidle'); const counter = await menu(desk.p); say('the counter’s menu', counter); expect.soft(counter).not.toContain('Change the estimate'); const no = await desk.own.post(`/api/jobs/${job.id}/change-estimate`, { data: { id: job.id, reason: 'E2E' }, headers: { 'idempotency-key': randomUUID() } }); say('the counter, straight to the server', no.status()); expect.soft(no.status()).toBe(403); await desk.close();
  const t = await personPage(browser, baseURL!, who.email); await t.p.goto(job.url); await expect(t.p.getByRole('heading', { level: 1, name: job.heading })).toBeVisible(); await change(t.p, 'Controller is fine'); say('the technician afterwards', { steps: await steps(t.p), tabs: await t.p.getByRole('tab').allInnerTexts(), panel: (await panel(t.p).innerText()).slice(0, 200) }); await t.close();
  await page.goto(job.url); await expect(tab(page, 'Estimate')).toHaveAttribute('aria-selected', 'true'); await service(page); await panel(page).getByRole('button', { name: new RegExp(`(Remove|Delete).*${PART}`) }).click(); await sendIt(page, 2); await answer(page, 'approved'); await page.getByRole('button', { name: 'Repair done' }).click(); await expect(page.getByText('Repair done: ready for pickup.').first()).toBeVisible(); expect(await versions(job.id)).toEqual(['1 superseded', '2 approved']); say('at ready, the menu', await menu(page));
  await page.getByRole('button', { name: 'Create invoice' }).click(); await expect(page.getByRole('dialog', { name: 'Create invoice' }).getByLabel('Amount')).toHaveValue('354.00');
  // Waiting for a part on order: back to the estimate, approved again, and it waits again.
  const wait = await repairing(page, browser, baseURL!, `Wait ${R}`); await send('post', `/jobs/${wait.id}/orders`, { id: wait.id, itemId: partId, count: 1, expectedOn: null }); expect(await status(wait.id)).toBe('parts'); await page.goto(wait.url); await change(page, 'Dearer part'); await page.goto(wait.url); await page.getByLabel(`Rate of ${PART}`).fill('250'); await sendIt(page, 2); await answer(page, 'approved'); await expect.poll(() => status(wait.id)).toBe('parts'); await page.reload(); say('approved again with a part on order', { status: await status(wait.id), tab: await page.locator('.record-tabs [aria-selected="true"]').innerText() });
  // Declined with a part already fitted.
  const no2 = await repairing(page, browser, baseURL!, `Nay ${R}`); await page.goto(no2.url); await page.getByRole('button', { name: `Fit ${PART}` }).click(); await expect(page.getByText('Fitted and issued from stock.').first()).toBeVisible(); await change(page, 'Service too'); await page.goto(no2.url); await service(page); await sendIt(page, 2); await answer(page, 'declined'); await page.waitForTimeout(800); await page.reload(); await expect(page.getByRole('heading', { level: 1, name: no2.heading })).toBeVisible(); await page.waitForLoadState('networkidle'); say('declined with a part fitted', { status: await status(no2.id), versions: await versions(no2.id), steps: await steps(page), menu: await menu(page), notes: await page.locator('#main [role=alert], #main [role=status], #main .kit-field-hint').allInnerTexts() });
  // The way on: back to repair, done, and billed at the last approved version (part only), its amount shown.
  await more(page).click(); await page.getByRole('menuitem', { name: 'Not ready: back to repair' }).click(); const again = page.getByRole('dialog'); await again.getByLabel('Reason').fill('Goes on as first approved'); await again.getByRole('button', { name: 'Back to repair' }).click(); await expect(again).toHaveCount(0); await page.getByRole('button', { name: 'Repair done' }).click(); await page.getByRole('button', { name: 'Create invoice' }).click();
  const d = page.getByRole('dialog', { name: 'Create invoice' }); await page.waitForLoadState('networkidle'); say('the bill after a decline', { text: (await d.innerText()).slice(0, 300), amount: await d.getByLabel('Amount').inputValue() }); await expect.soft(d.getByLabel('Amount')).toHaveValue('236.00'); await d.getByLabel('Amount').fill('236.00'); await d.getByRole('button', { name: 'Create invoice' }).click(); await expect(page.getByText(/Invoice .* made and the job handed back/).first()).toBeVisible();
});

test('warned of a missing list price and GST rate before billing, and the approval names the job', async ({ page, browser, baseURL }) => {
  const customer = `Warn ${R}`, job = await newJob(page, customer, customer, false), id = idOf(job.url); await openFromBoard(page, job, customer); await pick(page, '1', BARE); await diagnose(page); await tab(page, 'Estimate').click(); await page.getByLabel(`Rate of ${BARE}`).fill('90');
  await expect(panel(page).getByText(NOLIST)).toBeVisible(); await expect(panel(page).getByText(/No GST rate covers HSN .*So this total is without GST\./)).toBeVisible(); await expect.soft(page.getByText(/^Total with GST/)).toHaveCount(0); say('typing with no rate', await panel(page).locator('.kit-field-hint').allInnerTexts()); await expect.soft(panel(page).getByRole('link', { name: 'Price lists' })).toHaveAttribute('href', '/admin/price-lists'); await expect.soft(panel(page).getByRole('link', { name: 'GST rates' })).toHaveAttribute('href', '/admin/gst-rates'); await small(page, 'the warnings, typing');
  const head = await personPage(browser, baseURL!, (await seedPerson('service_head', { name: `E2E Head ${R}` })).email); await page.getByRole('button', { name: 'Save prices' }).click(); await expect(page.getByText('Prices saved.').first()).toBeVisible(); await head.p.goto(job.url); await expect(head.p.getByText(NOLIST)).toBeVisible(); say('the service head', { hints: await panel(head.p).locator('.kit-field-hint').allInnerTexts(), links: await panel(head.p).getByRole('link').allInnerTexts() }); await head.close();
  await sendIt(page, 1); await expect.soft(panel(page).getByText(NOLIST)).toBeVisible(); await expect.soft(panel(page).getByText(/So this total is without GST/)).toBeVisible(); await small(page, 'the warnings, sent');
  await page.getByRole('button', { name: 'Make a tracking link' }).click(); const address = await page.getByLabel('Tracking link').inputValue(), ctx = await browser.newContext({ baseURL: baseURL! }), seen = await ctx.newPage(); await seen.goto(address); await expect(seen.getByText(/before GST/).first()).toBeVisible(); const told = await seen.locator('body').innerText(); say('the link, no GST rate', told.slice(0, 500)); expect.soft(told, 'staff notes stay with staff').not.toMatch(/list price|without GST|No GST rate|approval/i); await ctx.close();
  // Revised to the part whose HSN has a rate: only the list price is missing.
  await page.getByRole('button', { name: 'Revise', exact: false }).first().click(); await panel(page).getByRole('button', { name: new RegExp(`(Remove|Delete).*${BARE}`) }).click(); await service(page); await expect(page.getByText(/^Total with GST/)).toContainText('354.00'); await expect.soft(panel(page).getByText(/without GST/)).toHaveCount(0); await expect.soft(panel(page).getByText(NOLIST)).toBeVisible(); await sendIt(page, 2); await answer(page, 'approved'); await page.getByRole('button', { name: 'Repair done' }).click();
  await page.getByRole('button', { name: 'Create invoice' }).click(); const d = page.getByRole('dialog', { name: 'Create invoice' }); await expect(d.getByLabel('Amount')).toHaveValue('354.00'); await d.getByRole('button', { name: 'Create invoice' }).click(); await expect(d.getByRole('alert')).toBeVisible(); say('billing with no list price', await d.getByRole('alert').innerText()); await d.getByRole('button', { name: 'Send for approval' }).click(); await expect(page.getByText('This bill is waiting for approval.')).toBeVisible();
  // W12, as the owner sees it, on both lists.
  const oc = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), o = await oc.newPage(); await o.goto('/approvals'); const row = o.getByRole('row').filter({ hasText: `job ${job.number}` }); await expect(row).toHaveCount(1); await expect.soft(row).toContainText('Workshop bill'); await expect.soft(row).not.toContainText('Sales order'); say('the approvals row', { text: await row.innerText(), names: await row.getByRole('button').or(row.getByRole('link')).evaluateAll((e) => e.map((x) => x.getAttribute('aria-label') ?? x.textContent)) }); await small(o, 'approvals');
  await o.goto('/sales/approvals'); const named = o.getByRole('link', { name: `Open workshop bill, job ${job.number}` }); await expect(named).toBeVisible(); say('sales approvals', (await o.locator('#main').innerText()).slice(0, 400)); await small(o, 'sales approvals'); await named.click(); await expect(o.getByText('This is the bill for a service job.')).toBeVisible();
  const q = (v: unknown) => encodeURIComponent(JSON.stringify(v)), r = oc.request, list = (await (await r.get(`/api/approvals/sales-order-override?input=${q({ filter: {}, limit: 100 })}`)).json()) as { items: { id: string; about: { ref: string | null } | null }[] }, ask = list.items.find((x) => x.about?.ref === job.number)!.id, { versionHash } = (await (await r.get(`/api/approvals/sales-order-override/${ask}?input=${q({ id: ask })}`)).json()) as { versionHash: string }; const res = await r.post(`/api/approvals/sales-order-override/${ask}/decision`, { headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin }, data: { id: ask, decision: 'approve', versionHash } }); expect(res.status(), await res.text()).toBe(200); await oc.close();
  await page.reload(); await expect(page.getByText('This bill is approved.')).toBeVisible(); await page.getByRole('button', { name: 'Complete the bill' }).click(); await page.getByRole('dialog', { name: 'Complete the bill' }).getByRole('button', { name: 'Complete the bill' }).click(); await page.getByRole('link', { name: /^Invoice / }).click(); await expect(page.getByText('Place of supply')).toBeVisible(); await expect.soft(page.getByText('Ship to')).toHaveCount(0); expect(await status(id)).toBe('handed_back');
});

test('a job reopened after its return: the part billed then is not billed again, and can be fitted afresh', async ({ page, browser, baseURL }) => {
  const notWorth = async () => { await tab(page, 'Estimate').click(); await panel(page).getByRole('button', { name: 'Not worth repairing' }).click(); const d = page.getByRole('dialog', { name: 'Not worth repairing' }); await d.getByRole('textbox').fill('Beyond repair'); await d.getByRole('button', { name: 'Not worth repairing' }).click(); await expect(d).toHaveCount(0); };
  const returned = async (id: string, cash: string | null) => send<{ invoice: { id: string; number: string } | null }>('post', `/jobs/${id}/return`, { id, businessDate: indiaDate(new Date()), payments: cash === null ? [] : [{ method: 'cash', amount: cash }] });
  const reopenIt = async (url: string) => { await page.goto(url); await expect(page.getByRole('heading', { level: 1, name: /^Job S/ })).toBeVisible(); const plain = page.getByRole('main').getByRole('button', { name: 'Reopen job', exact: true }); if (await plain.count() > 0) await plain.click(); else { await more(page).click(); await page.getByRole('menuitem', { name: /^Reopen/ }).click(); } const d = page.getByRole('dialog'); await d.getByLabel('Reason').fill('Came back'); await d.getByRole('button', { name: /^Reopen/ }).click(); await expect(d).toHaveCount(0); };
  const invoices = async (who: string) => (await sql("select i.number, i.total::text as total from radcore.invoices i join radcore.parties p on p.id = i.party_id where p.name = $1 and i.status = 'posted' order by i.number", [who])).map((r) => String(r['total']));
  const fitIt = async () => { await tab(page, 'Parts').click(); await page.getByRole('button', { name: `Fit ${PART}` }).click(); await expect(page.getByText('Fitted and issued from stock.').first()).toBeVisible(); };
  // Called off, billed for the part, reopened and called off again: no second invoice.
  const off = await repairing(page, browser, baseURL!, `Once ${R}`); await page.goto(off.url); await fitIt(); await change(page, 'Too far gone'); await page.goto(off.url); await notWorth(); await expect.poll(() => status(off.id)).toBe('ready'); await page.reload(); await expect.soft(page.getByText(/can.t be handed back unrepaired from here\. Use .Not ready: back to repair/)).toBeVisible(); say('called off with a part fitted', { steps: await steps(page), menu: await menu(page) });
  const first = await returned(off.id, '236.00'); say('the first return', first); expect(first.invoice).not.toBeNull(); await reopenIt(off.url); expect(await status(off.id)).toBe('quote'); await page.reload(); await notWorth(); await expect.poll(() => status(off.id)).toBe('ready'); await page.reload(); await page.waitForLoadState('networkidle'); say('called off again', { steps: await steps(page), menu: await menu(page) }); const second = await returned(off.id, null); say('the second return', second); expect(second.invoice).toBeNull(); expect(await invoices(`Once ${R}`)).toEqual(['236.00']);
  // Billed for the part, reopened and repaired: fitted afresh, kept while the estimate changes again, and billed for the second part only.
  const on = await repairing(page, browser, baseURL!, `Twice ${R}`); await page.goto(on.url); await fitIt(); await change(page, 'Too far gone'); await page.goto(on.url); await notWorth(); await expect.poll(() => status(on.id)).toBe('ready'); await returned(on.id, '236.00'); await reopenIt(on.url); await page.reload(); await expect(page.getByLabel(`Rate of ${PART}`)).toBeVisible();
  // The part billed before is not asked for.
  await service(page); await panel(page).getByRole('button', { name: new RegExp(`(Remove|Delete).*${PART}`) }).click(); await sendIt(page, 2); await answer(page, 'approved'); await expect.poll(() => status(on.id)).toBe('repair'); await change(page, 'The part after all'); await page.goto(on.url); say('offered after reopening', await panel(page).getByRole('button').allInnerTexts()); await panel(page).getByRole('button', { name: `Add part: ${PART}` }).click(); await page.getByLabel(`Rate of ${PART}`).fill('200'); await sendIt(page, 3); await answer(page, 'approved'); await expect.poll(() => status(on.id)).toBe('repair'); await page.goto(on.url); await expect.soft(page.getByRole('button', { name: 'Repair done' })).toBeDisabled();
  await fitIt(); await change(page, 'Once more'); await page.goto(on.url); await panel(page).getByRole('button', { name: new RegExp(`(Remove|Delete).*${PART}`) }).click(); await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText(`${PART} is already fitted: keep it on the estimate, quantity 1`)).toBeVisible(); await page.goto(on.url); if (await page.getByLabel(`Rate of ${PART}`).count() === 0) { await panel(page).getByRole('button', { name: `Add part: ${PART}` }).click(); await page.getByLabel(`Rate of ${PART}`).fill('200'); }
  await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText(/^Version \d+ sent: waiting for the customer\.$/)).toBeVisible(); await answer(page, 'approved'); await page.getByRole('button', { name: 'Repair done' }).click(); await page.getByRole('button', { name: 'Create invoice' }).click(); const d = page.getByRole('dialog', { name: 'Create invoice' }); await expect(d.getByLabel('Amount')).toHaveValue('590.00'); await d.getByRole('button', { name: 'Create invoice' }).click(); await expect(page.getByText(/Invoice .* made and the job handed back/).first()).toBeVisible(); expect(await invoices(`Twice ${R}`)).toEqual(['236.00', '590.00']); say('versions at the end', await versions(on.id));
});

test('a free service keeps its zero when prices are saved', async ({ page }) => {
  const who = `Zero ${R}`, job = await newJob(page, who, who, false); await openFromBoard(page, job, who); await pick(page, '1'); await diagnose(page); await tab(page, 'Estimate').click(); await page.getByLabel(`Rate of ${PART}`).fill('200'); await page.getByLabel('Add a service').selectOption({ index: 1 }); await page.getByRole('button', { name: 'Add service line' }).click(); const free = page.getByLabel(/^Rate of /).last(); await expect(free).toHaveValue('0');
  for (const time of ['first', 'second']) { const put = page.waitForResponse((x) => x.request().method() === 'PUT' && x.url().includes('/estimate')); await page.getByRole('button', { name: 'Save prices' }).click(); expect((await put).status()).toBe(200); await page.waitForLoadState('networkidle'); say(`a free service, ${time} save`, await free.inputValue()); await expect.soft(free).toHaveValue(/^0(\.0+)?$/); }
  await sendIt(page, 1);
});

test('under warranty no list price is asked for', async ({ page }) => {
  const free = await newJob(page, `Free ${R}`, `Free ${R}`, true); await openFromBoard(page, free, `Free ${R}`); await pick(page, '1'); await diagnose(page); await tab(page, 'Estimate').click(); await expect(page.getByText(/^Total with GST/)).toBeVisible(); await expect.soft(page.getByText(NOLIST)).toHaveCount(0); await sendIt(page, 1); await expect.soft(page.getByText(NOLIST)).toHaveCount(0);
});
