// RAD-277: a document's lines are a table where their columns fit and cards where they don't, in each browser's own text.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { seedCompany, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 4).toUpperCase();
const ITEM = `Fit scooter with a long name ${u}`;
const BUYER = `Fit Traders ${u}`;
const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;

async function api(r: APIRequestContext, path: string, data: unknown): Promise<{ id: string }> {
  const res = await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as { id: string };
}

async function pick(page: Page, label: string, name: string) {
  await page.getByRole('combobox', { name: label }).first().fill(name);
  await page.getByRole('option', { name: new RegExp(`^${name}`) }).click();
}

const carded = (page: Page) => page.locator('#main .kit-table-stack').first().evaluate((el) => el.classList.contains('kit-table-carded'));

test('a quote’s lines in lakhs: a table where it fits, cards where it doesn’t, never a swipe or a flip', async ({ page }) => {
  // A draft's tax needs the company's state and the item's rate: without them CGST is blank and its cell hidden.
  await seedCompany();
  const rate = await page.request.put('/api/gst/rates', { data: { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' },
    headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(rate.status(), await rate.text()).toBe(200);
  const { id: categoryId } = await api(page.request, '/item-categories', { name: `Fit goods ${u}` });
  await api(page.request, '/items', { sku: `FIT-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '30' });
  await api(page.request, '/parties', { name: BUYER, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null,
    addressLine1: '12 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' });
  await page.goto('/sales/quotes/new');
  await pick(page, 'Customer', BUYER);
  await pick(page, 'Item', ITEM);
  await page.getByLabel(/^Rate/).first().fill('1234567.89');
  await page.getByRole('button', { name: 'Add a section' }).click();
  await page.getByLabel('Section heading').fill('Accessories');
  await page.getByRole('button', { name: 'Save the quote' }).click();
  await expect(page).toHaveURL(/\/sales\/quotes\/[0-9a-f-]{36}$/);
  await expect(page.locator('#main .kit-table-stack')).toContainText('₹12,34,567.89');

  // Wide, it stays a table.
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(() => carded(page)).toBe(false);

  // A redraw at the foot of the page leaves the reader there.
  await page.setViewportSize({ width: 1600, height: 400 });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const foot = await page.evaluate(() => window.scrollY);
  expect(foot).toBeGreaterThan(0);
  await page.setViewportSize({ width: 1590, height: 400 });
  await page.setViewportSize({ width: 1600, height: 400 });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(foot);

  // Narrowing: whatever it is at a width, nothing swipes; the first width it turns to cards is the edge.
  let edge = 0;
  for (let width = 1400; width >= 320; width -= 24) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.locator('#main .kit-table-stack .kit-table-scroll').evaluate((el) => el.scrollWidth - el.clientWidth), `sideways at ${width}`).toBeLessThanOrEqual(0);
    if (edge === 0 && await carded(page)) edge = width;
  }
  // A card with room sets its values in two columns; on a phone, one under the other.
  const columns = () => page.locator('#main .kit-table-stack tbody tr').first().evaluate((tr) =>
    new Set([...tr.children].slice(1).filter((c) => c.getClientRects().length > 0).map((c) => Math.round(c.getBoundingClientRect().left))).size);
  await page.setViewportSize({ width: 760, height: 900 });
  await expect.poll(columns).toBe(2);
  await page.setViewportSize({ width: 390, height: 900 });
  await expect.poll(columns).toBe(1);
  // In a card an item is named; a section is only its heading.
  const named = (text: string) => page.locator('#main .kit-table-stack tbody tr > :first-child', { hasText: text }).evaluate((cell) => getComputedStyle(cell, '::before').content);
  // The drawn name's alternative text is empty: a screen reader has it from the column's heading.
  expect(await named(ITEM)).toBe('"Item" / ""');
  expect(await named('Accessories')).toBe('none');
  // The tab says "Lines", so the caption is for screen readers; a phone's card leaves out a zero IGST, not the CGST.
  await expect(page.locator('#main .kit-table-stack caption')).toHaveClass('visually-hidden');
  const cell = (label: string) => page.locator(`#main .kit-table-stack tbody tr:first-child [data-label="${label}"]`);
  await expect(cell('IGST')).toBeHidden();
  await expect(cell('CGST')).toBeVisible();
  await expect(cell('Rate')).toHaveText('₹12,34,567.89');

  // The totals stand at the right under the lines on a wide screen, and take the width on a phone.
  const gaps = () => page.locator('#main .record-totals').evaluate((dl) => {
    const box = dl.getBoundingClientRect(), first = dl.firstElementChild!.getBoundingClientRect(), last = dl.lastElementChild!.getBoundingClientRect();
    return { left: first.left - box.left, right: box.right - last.right };
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(async () => (await gaps()).left).toBeGreaterThan(300);
  expect((await gaps()).right).toBeLessThan(24);
  await page.setViewportSize({ width: 390, height: 900 });
  await expect.poll(async () => (await gaps()).left).toBeLessThan(1);

  // At the edge it holds still.
  await page.setViewportSize({ width: edge, height: 900 });
  const seen = await page.locator('#main .kit-table-stack').first().evaluate((el) => new Promise<number>((done) => {
    let changes = 0, last = el.classList.contains('kit-table-carded');
    const tick = setInterval(() => { const now = el.classList.contains('kit-table-carded'); if (now !== last) changes += 1; last = now; }, 20);
    setTimeout(() => { clearInterval(tick); done(changes); }, 1000);
  }));
  expect(seen, `flips at ${edge}`).toBeLessThanOrEqual(1);
});
