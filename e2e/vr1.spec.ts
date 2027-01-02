// Test round only, never merged (RAD-278, declined total): what still applies after a declined change. Made-up data.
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

const say = (what: string, v: unknown) => console.log(`OCe ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const PART = `E2E controller ${R}`, tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }), idOf = (url: string) => url.split('/').pop()!;
test.describe.configure({ timeout: 280_000 });
async function pick(page: Page, count: string, name = PART) { await tab(page, 'Parts').click(); await page.getByLabel(`Quantity of ${name}`).fill(count); await page.getByLabel(`Quantity of ${name}`).press('Enter'); await expect(page.getByRole('heading', { name: 'Parts picked' }).locator('xpath=following-sibling::ul[1]')).toContainText(name); }
async function small(page: Page, what: string) { for (const width of [320, 390]) { await page.setViewportSize({ width, height: 740 }); await page.waitForTimeout(250); say(`${what} at ${String(width)}, faults`, await faults(page)); } await expectAccessible(page); await page.emulateMedia({ colorScheme: 'dark' }); await expectAccessible(page); await page.emulateMedia({ colorScheme: 'light' }); await page.setViewportSize({ width: 1280, height: 800 }); }
const panel = (page: Page) => page.getByRole('tabpanel');
async function service(page: Page) { await page.getByLabel('Add a service').selectOption({ index: 1 }); await page.getByRole('button', { name: 'Add service line' }).click(); await page.getByLabel(/^Rate of /).last().fill('300'); }
async function sendIt(page: Page, version: number) { await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText(`Version ${String(version)} sent: waiting for the customer.`)).toBeVisible(); }
async function answer(page: Page, result: 'approved' | 'declined') { await page.getByLabel('Answer', { exact: true }).selectOption(result); if (result === 'declined') await page.getByLabel(/^Reason/).fill('Too dear'); const a = page.waitForResponse((x) => x.url().endsWith('/estimate/answer')); await page.getByRole('button', { name: 'Record answer' }).click(); expect((await a).status()).toBe(200); }
/** More > Change the estimate, with a reason. */
async function change(page: Page, why: string) { await more(page).click(); await page.getByRole('menuitem', { name: 'Change the estimate' }).click(); const d = page.getByRole('dialog', { name: 'Change the estimate' }); await d.getByLabel('Reason').fill(why); await d.getByRole('button', { name: 'Back to estimate' }).click(); await expect(page.getByText('Back at the estimate.').first()).toBeVisible(); await expect(d).toHaveCount(0); }
const steps = async (p: Page) => p.getByRole('main').getByRole('button', { name: /^(Repair done|Not ready: back to repair|Hand back unrepaired|Create invoice)$/ }).allInnerTexts();
const status = async (id: string) => String((await sql('select status from radcore.jobs where id = $1', [id]))[0]!['status']);
async function repairing(page: Page, browser: Browser, baseURL: string, who: string) {
  const job = await newJob(page, who, who, false); await priceList(browser, baseURL, who, job.url); await openFromBoard(page, job, who); await pick(page, '1'); await diagnose(page); await tab(page, 'Estimate').click(); await expect(page.getByLabel(`Rate of ${PART}`)).toHaveValue(/^200(\.0+)?$/); await sendIt(page, 1); await answer(page, 'approved'); await expect(page.getByRole('button', { name: 'Repair done' })).toBeVisible(); return { ...job, id: idOf(job.url) };
}

test('after a declined change, the approved total is the one given, to staff and to the customer', async ({ page, browser, baseURL }) => {
  const SAID = /^The change was declined\. /;
  const link = async () => { await page.getByRole('button', { name: 'Make a tracking link' }).click(); const address = await page.getByLabel('Tracking link').inputValue(), ctx = await browser.newContext({ baseURL: baseURL! }), seen = await ctx.newPage(); await seen.goto(address); await expect(seen.getByRole('heading', { level: 1 })).toBeVisible(); return { seen, close: () => ctx.close() }; };
  const onTab = async () => { await page.reload(); await expect(page.getByRole('heading', { level: 1, name: /^Job S/ })).toBeVisible(); await tab(page, 'Estimate').click(); await expect(panel(page).getByText(/^Version \d+ /)).toBeVisible(); return panel(page).getByText(SAID).allInnerTexts(); };
  // A part fitted, a dearer change declined.
  const job = await repairing(page, browser, baseURL!, `Kept ${R}`); await page.goto(job.url); await page.getByRole('button', { name: `Fit ${PART}` }).click(); await expect(page.getByText('Fitted and issued from stock.').first()).toBeVisible(); await change(page, 'Service too'); await page.goto(job.url); await expect.soft(page.getByLabel(`Rate of ${PART}`), 'a saved rate reads as money').toHaveValue('200.00'); await service(page); await sendIt(page, 2); const c = await link();
  await expect.soft(panel(page).getByText(SAID), 'nothing is said before the answer').toHaveCount(0); await expect.soft(c.seen.getByText(SAID)).toHaveCount(0); await page.reload(); await answer(page, 'declined'); await expect.poll(() => status(job.id)).toBe('ready');
  const check = async (when: string) => { const staff = await onTab(); await c.seen.reload(); await expect(c.seen.getByRole('heading', { level: 1 })).toBeVisible(); await c.seen.waitForLoadState('networkidle'); const customer = await c.seen.getByText(SAID).allInnerTexts(); say(when, { status: await status(job.id), staff, customer, totals: await c.seen.getByText(/Total|to pay|due/i).allInnerTexts() }); return { staff, customer }; };
  const want = ['The change was declined. The approved estimate still applies: ₹236.00 with GST.']; for (const when of ['declined', 'back in repair', 'repaired']) {
    if (when === 'back in repair') { await more(page).click(); await page.getByRole('menuitem', { name: 'Not ready: back to repair' }).click(); const d = page.getByRole('dialog'); await d.getByLabel('Reason').fill('As first approved'); await d.getByRole('button', { name: 'Back to repair' }).click(); await expect(d).toHaveCount(0); }
    if (when === 'repaired') { await page.getByRole('button', { name: 'Repair done' }).click(); await expect.poll(() => status(job.id)).toBe('ready'); }
    const got = await check(when); expect.soft(got.staff, `${when}: staff`).toEqual(want); expect.soft(got.customer, `${when}: customer`).toEqual(want); if (when === 'declined') { await small(page, 'the estimate, declined'); await small(c.seen, 'the link, declined'); }
  }
  await page.getByRole('button', { name: 'Create invoice' }).click(); const bill = page.getByRole('dialog', { name: 'Create invoice' }); await expect(bill.getByLabel('Amount')).toHaveValue('236.00'); await bill.getByRole('button', { name: 'Create invoice' }).click(); await expect(page.getByText(/Invoice .* made and the job handed back/).first()).toBeVisible(); const after = await check('billed'); expect.soft(after.staff).toEqual([]); expect.soft(after.customer).toEqual([]); await c.close();
  // Nothing fitted: called off by the decline, so nothing is to pay.
  const none = await repairing(page, browser, baseURL!, `None ${R}`); await change(page, 'Dearer'); await page.goto(none.url); await service(page); await sendIt(page, 2); await answer(page, 'declined'); await expect.poll(() => status(none.id)).toBe('ready'); const n = await link(); const free = ['The change was declined. There is nothing to pay.'], got = { staff: await onTab(), customer: await n.seen.getByText(SAID).allInnerTexts() }; say('declined with nothing fitted', { ...got, steps: await steps(page), link: (await n.seen.locator('body').innerText()).slice(0, 700) }); expect.soft(got).toEqual({ staff: free, customer: free }); await small(n.seen, 'the link, nothing to pay');
  // Taken on after all, the approved estimate is what applies again.
  await more(page).click(); await page.getByRole('menuitem', { name: 'Not ready: back to repair' }).click(); const r = page.getByRole('dialog'); await r.getByLabel('Reason').fill('Goes on'); await r.getByRole('button', { name: 'Back to repair' }).click(); await expect(r).toHaveCount(0); expect.soft(await onTab(), 'taken on after all').toEqual(want); await n.close();
  // A first estimate declined has no approved one behind it; and a change approved says nothing.
  const first = await newJob(page, `First ${R}`, `First ${R}`, false); await openFromBoard(page, first, `First ${R}`); await diagnose(page); await tab(page, 'Estimate').click(); await service(page); await sendIt(page, 1); await answer(page, 'declined'); await expect.poll(() => status(idOf(first.url))).toBe('ready'); expect.soft(await onTab(), 'a first estimate declined').toEqual([]);
  const yes = await repairing(page, browser, baseURL!, `Yes ${R}`); await change(page, 'Service too'); await page.goto(yes.url); await service(page); await sendIt(page, 2); await answer(page, 'approved'); await expect.poll(() => status(yes.id)).toBe('repair'); expect.soft(await onTab(), 'an approved change').toEqual([]);
});
