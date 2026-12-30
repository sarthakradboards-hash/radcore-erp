// RAD-183 (ADR-011, M6-W4): a job is diagnosed: its checklist ticked, parts picked from the catalog (those fitting the
// model first, all one click away, no price shown), and the diagnosis submitted; and a job that can't be fixed goes to
// ready as unrepaired. The catalog (type, checklist, model, parts) is seeded through W11's setup routes, new each run; the
// jobs are taken in through the desk screen, as W1's spec does.
import { randomBytes, randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson } from './people.ts';
import { openYearFor } from './seed-stock.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
let api: APIRequestContext;
// Saving the job before its photo and signatures are checked answers 422 not_ready; the save is retried.
// 409: the customer answers a version the desk has since revised.
test.use({ expectedStatuses: [404, 409, 422] });

async function send<T>(method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

test.beforeAll(async ({ baseURL }) => {
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Diagnosis ${R}` })).email);
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E diagnosis ${R}` });
  // An HSN of this run's own, at 18%, so the amount to pay on the tracking page is known.
  const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
  await send('put', '/gst/rates', { hsn, effectiveFrom: '2025-04-01', rate: '18', source: 'E2E', note: null, reason: 'E2E' });
  const item = async (sku: string, name: string) => (await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-${sku}`, name: `${name} ${R}`, categoryId,
    hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null })).id;
  const { id: typeId } = await send<{ id: string }>('post', '/service/product-types', { name: `E2E diag type ${R}` });
  await send('put', `/service/product-types/${typeId}/checklist`, { items: ['Battery', 'Motor'] });
  const model = await item('M1', 'E2E model');
  const other = await item('M2', 'E2E other model');
  await send('put', `/service/models/${model}`, { productTypeId: typeId, warrantyMonths: 12 });
  await send('put', `/service/models/${other}`, { productTypeId: typeId, warrantyMonths: 12 });
  const part = async (sku: string, name: string, fits: string[]) => send('put', `/service/parts/${await item(sku, name)}`,
    { productTypeId: typeId, warrantyMonths: 6, active: true, fits });
  await part('P1', 'E2E fitting part', [model]);
  await part('P2', 'E2E other part', [other]);
});
test.afterAll(async () => { await api?.dispose(); });
test.beforeEach(async ({ page }) => { await page.context().addCookies((await api.storageState()).cookies); });

/** Takes a device of the model in at the desk (a new customer each time) and opens its job card. */
async function takeIn(page: Page, issue: string): Promise<string> {
  await page.goto('/workshop/intake');
  await page.getByLabel('Mobile number').fill(`9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`);
  await page.getByRole('button', { name: 'Find customer' }).click();
  await page.getByLabel('Name', { exact: true }).fill(`Ravi ${R}`);
  await page.getByLabel('Model', { exact: true }).selectOption({ label: `E2E model ${R}` });
  await page.getByLabel('Serial number').fill(`SN-${randomUUID().slice(0, 6)}`);
  await page.getByLabel('What is wrong with it').fill(issue);
  await page.getByLabel('Add a photo').setInputFiles({ name: 'device.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('1 of 3 added')).toBeVisible();
  for (const who of ['Customer’s signature', 'Receiver’s signature']) {
    const group = page.getByRole('group', { name: who });
    const pad = group.getByRole('img', { name: who });
    // Drawn again if it wasn't taken: a stroke that misses a pad which has just moved sends nothing (seen in CI).
    // "Signature accepted." shows only once the upload is confirmed.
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
  await expect(async () => {
    await page.getByRole('button', { name: 'Save and number the job' }).click();
    await expect(page.locator('#main').getByRole('status').filter({ hasText: /Taken in as S\d{3,}/ })).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  const number = /S\d{3,}/.exec(await page.locator('#main').getByRole('status').filter({ hasText: /Taken in as S\d{3,}/ }).innerText())?.[0] ?? '';
  await page.goto('/workshop/jobs');
  await page.getByRole('row').filter({ hasText: number }).getByRole('link', { name: number }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Job ${number}` })).toBeVisible();
  return number;
}

const say = (what: string, v: unknown) => console.log(`O842 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const shot = async (p: Page, name: string) => { if (test.info().project.name !== 'webkit') await p.screenshot({ path: `e2e/shots/842-${test.info().project.name}-${name}.png`, fullPage: true }); };
/** Whatever is wrong with how the lines are laid out at this width, in words. */
const layout = (p: Page) => p.evaluate(() => {
  const out: string[] = [], root = document.querySelector('#main')!, wide = window.innerWidth >= 768;
  const over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`page scrolls sideways by ${over}`);
  const name = (e: Element) => `${e.tagName} ${e.getAttribute('aria-label') ?? (e as HTMLInputElement).name ?? ''}`;
  const heads = [...root.querySelectorAll('.record-heads > *')].map((h) => h.getBoundingClientRect());
  for (const f of root.querySelectorAll<HTMLElement>('.record-lines .record-line:not(.record-heads), .record-text')) {
    const what = f.querySelector('legend')?.textContent ?? f.querySelector('.record-name')?.textContent ?? '?', box = f.getBoundingClientRect();
    const parts = [...f.querySelectorAll<HTMLElement>('input, textarea, button, .record-amount, .record-name')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; });
    for (const e of parts) {
      const r = e.getBoundingClientRect();
      if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`${what}: ${name(e)} sticks out of its row`);
      if (e.scrollWidth > e.clientWidth + 1 && !(e instanceof HTMLButtonElement)) out.push(`${what}: ${name(e)} cut off, ${e.scrollWidth} in ${e.clientWidth} (${(e as HTMLInputElement).value ?? e.textContent})`);
      if (!wide && e.matches('button, input') && r.height < 40) out.push(`${what}: ${name(e)} only ${Math.round(r.height)} high on a phone`);
      for (const o of parts) if (o !== e && !e.contains(o) && !o.contains(e)) { const words = (z: Element) => { if (!z.matches('.record-name')) return z.getBoundingClientRect(); const g = document.createRange(); g.selectNodeContents(z); return g.getBoundingClientRect(); }, q = words(o), r = words(e); if (r.left < q.right - 2 && q.left < r.right - 2 && r.top < q.bottom - 2 && q.top < r.bottom - 2 && name(e) < name(o)) out.push(`${what}: ${name(e)} lies over ${name(o)}`); }
    }
    if (wide && f.matches('.record-line')) {
      const row = [...f.querySelectorAll<HTMLElement>('input')].map((e) => e.getBoundingClientRect());
      if (row.some((r) => Math.abs(r.top - row[0]!.top) > 2)) out.push(`${what}: boxes not on one row: ${row.map((r) => Math.round(r.top)).join()}`);
      row.forEach((r, i) => { const h = heads[i === 0 && f.querySelector('.record-name') === null ? 0 : i + (f.querySelector('.record-name') === null ? 0 : 1)]; if (h !== undefined && Math.abs(h.right - r.right) > 3 && Math.abs(h.left - r.left) > 3) out.push(`${what}: box ${i} not under its heading`); });
    }
    if (!wide) for (const i of f.querySelectorAll<HTMLInputElement>('.record-line input')) { const l = i.labels?.[0]?.getBoundingClientRect(); if (f.matches('.record-line') && (l === undefined || l.width < 5)) out.push(`${what}: ${name(i)} has no visible label on a phone`); }
  }
  // The crosses of lines, sections and notes are in one column (#910).
  const xs = [...root.querySelectorAll<HTMLElement>('.record-lines .record-x, .record-lines .record-text button[aria-label^="Remove"], .record-text button[aria-label^="Remove"]')].filter((e) => e.checkVisibility()).map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.left + r.width / 2); });
  if (wide && xs.length > 1 && Math.max(...xs) - Math.min(...xs) > 2) out.push(`the crosses are not in one column: ${xs.join()}`);
  return [...new Set(out)];
});
async function look(p: Page, name: string, found: string[]) {
  for (const [w, h] of [[1366, 768], [1024, 768], [768, 1024], [360, 740], [320, 640]] as const) {
    await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(250);
    for (const x of await layout(p)) found.push(`${name} ${w}: ${x}`);
    await shot(p, `${name}-${w}`);
    if (w === 1366 || w === 320) await expectAccessible(p);
  }
  await p.setViewportSize({ width: 1366, height: 768 });
}
// RAD-184 (M6-W5): the service head prices a diagnosed job, sends the estimate, revises it, and records the customer's answer.
/** Takes a job in, picks a part and submits the diagnosis, so it waits in quote; opens its Estimate tab. */
async function toEstimate(page: Page, issue: string) {
  await takeIn(page, issue);
  await page.getByRole('tab', { name: 'Parts' }).click();
  await page.getByLabel(`Quantity of E2E fitting part ${R}`).fill('2');
  await page.getByLabel(`Quantity of E2E fitting part ${R}`).press('Enter');
  await expect(page.getByRole('heading', { name: 'Parts picked' }).locator('xpath=following-sibling::ul[1]')).toContainText('× 2');
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await page.getByRole('textbox', { name: 'Diagnosis', exact: true }).fill('Motor worn');
  await page.getByRole('button', { name: 'Submit diagnosis' }).click();
  await expect(page.getByText(/Diagnosed on/)).toBeVisible();
  await page.getByRole('tab', { name: 'Estimate' }).click();
}

test('842 estimate', async ({ page }) => {
  test.setTimeout(180_000); const found: string[] = [];
  await toEstimate(page, 'Estimate table');
  await page.getByLabel('Add a service').selectOption({ label: 'Service charge' }); await page.getByRole('button', { name: 'Add service line' }).click();
  await page.getByLabel(`Rate of E2E fitting part ${R}`).fill('1234567.89'); await page.getByLabel('Rate of Service charge').fill('300.50');
  await expect(page.locator('.record-total')).toContainText('₹24,69,436.28'); await look(page, 'estimate-filled', found);
  await page.getByLabel(`Rate of E2E fitting part ${R}`).fill('1,500'); await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText('Enter a price in rupees')).toBeVisible(); await look(page, 'estimate-refused', found);
  // Choosing a service leaves the line's own refusal on screen (#910).
  await page.getByLabel('Add a service').selectOption({ label: 'Service charge' }); await expect(page.getByText('Enter a price in rupees')).toBeVisible(); await page.getByLabel('Add a service').selectOption({ index: 0 }); await expect(page.getByText('Enter a price in rupees')).toBeVisible();
  await page.getByRole('button', { name: `Remove E2E fitting part ${R}` }).click(); say('estimate: cursor after a remove', await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 90)));
  await page.getByRole('button', { name: /^Remove Service charge/ }).click(); await page.getByRole('button', { name: 'Send estimate' }).click(); await page.waitForTimeout(1500);
  say('estimate: sent with no lines says', await page.locator('#main').getByRole('alert').allInnerTexts()); await expect(page.getByText('Price at least one line before sending.')).toBeVisible(); await look(page, 'estimate-empty', found);
  // The prices are saved, then the send itself is cut off: the page has to say so, and Send again has to work.
  await page.getByLabel('Add a service').selectOption({ label: 'Service charge' }); await page.getByRole('button', { name: 'Add service line' }).click(); await page.getByLabel('Rate of Service charge').fill('300');
  await page.route((x) => /\/estimate\/send$/.test(x.pathname), (r) => r.abort('aborted')); let saves = 0; page.on('response', (r) => { if (r.request().method() === 'PUT' && /estimate/.test(r.url())) saves += 1; });
  await page.getByRole('button', { name: 'Send estimate' }).click(); await page.waitForTimeout(2500);
  say('estimate: saved, then the send cut off says', { saves, alerts: await page.locator('#main').getByRole('alert').allInnerTexts(), sent: await page.getByText(/sent: waiting/).count() }); await shot(page, 'estimate-send-cut'); expect(saves).toBe(1); await expect(page.locator('#main').getByRole('alert').filter({ hasText: 'could not be saved' })).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' }); await page.getByRole('button', { name: 'Send estimate' }).click(); await expect(page.getByText(/sent: waiting for the customer/)).toBeVisible();
  say('estimate: LAYOUT', found); expect(found).toEqual([]);
});
