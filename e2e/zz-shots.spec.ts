// SCRATCH, never merged: one-screen pictures for RAD-277, with made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });
const u = randomUUID().slice(0, 4).toUpperCase();
const PLACE = `Showroom ${u}`;
const PLAIN = `Charger ${u}`;
const SERIAL = `City scooter ${u}`;
const HELMET = `Helmet ${u}`;
const BUYER = `Asha Traders ${u}`;
const CHASSIS = `MA9${u}0001`;
let partyId = '';
const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;

async function api<T>(r: APIRequestContext, method: 'post' | 'put', path: string, data: unknown): Promise<T> {
  const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const r = admin.request;
  const today = indiaDate(new Date());
  await openYearFor(today);
  await api(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'Sample', note: null, reason: 'Sample' });
  const { id: categoryId } = await api<{ id: string }>(r, 'post', '/item-categories', { name: `Goods ${u}` });
  const item = (sku: string, name: string, serialised: boolean) => api<{ id: string }>(r, 'post', '/items', {
    sku: `${sku}-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised, hasChassis: serialised, purchasePrice: '30' });
  const plain = await item('CH', PLAIN, false);
  const scooter = await item('SC', SERIAL, true);
  const helmet = await item('HM', HELMET, false);
  await item('BT', `Battery pack 48 V ${u}`, false);
  const { id: placeId } = await api<{ id: string }>(r, 'post', '/stock/locations', { code: `SH-${u}`, name: PLACE, kind: 'store' });
  await receiveStock([
    { itemId: plain.id, qty: '20', rate: '30' },
    { itemId: helmet.id, qty: '20', rate: '30' },
    { itemId: scooter.id, qty: '1', rate: '30', units: [{ serialNo: `S${CHASSIS}`, chassisNo: CHASSIS }] },
  ], placeId, today);
  partyId = (await api<{ id: string }>(r, 'post', '/parties', { name: BUYER, kinds: ['customer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: '12 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
  await admin.close();
});

async function addLines(page: Page) {
  await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
  for (const [name, rate] of [[PLAIN, '100.00'], [SERIAL, '5000.00'], [HELMET, '800.00']] as const) {
    await page.getByRole('button', { name: new RegExp(`^${name}`) }).click();
    await page.getByRole('group', { name }).getByLabel('Rate before GST').fill(rate);
  }
  await page.getByRole('group', { name: SERIAL }).getByRole('checkbox', { name: new RegExp(CHASSIS) }).check();
}

async function pickBuyer(page: Page) {
  const box = page.getByRole('combobox', { name: 'Customer', exact: true });
  await box.fill(BUYER);
  await page.getByRole('option', { name: BUYER, exact: true }).click();
}

async function pay(page: Page) {
  await page.getByRole('button', { name: 'Add cash', exact: true }).click();
  await page.getByRole('button', { name: 'Add UPI', exact: true }).click();
  await page.getByRole('group', { name: /^Payment 1:/ }).getByLabel('Amount').fill('1000.00');
}

const up = (page: Page) => page.evaluate(() => window.scrollTo(0, 0));
const open = async (page: Page, url: string) => { await page.goto(url); await page.getByLabel('Goods leave from').selectOption({ label: PLACE }); };

const SCREENS: Record<string, (page: Page) => Promise<void>> = {
  '1-quick-bill-empty': async (page) => { await open(page, '/sales/quick-bill'); },
  '2-quick-bill-three': async (page) => { await page.goto('/sales/quick-bill'); await addLines(page); await up(page); },
  '3-quick-bill-ticket': async (page) => { await page.goto('/sales/quick-bill'); await addLines(page); await page.getByRole('group', { name: PLAIN }).evaluate((n) => n.scrollIntoView({ block: 'start' })); await page.mouse.wheel(0, -100); },
  '4-quick-bill-payment': async (page) => { await page.goto('/sales/quick-bill'); await addLines(page); await page.getByRole('button', { name: 'Go to payment', exact: true }).click(); await pay(page); await up(page); },
  '5-new-invoice-empty': async (page) => { await open(page, '/sales/invoices/new-items'); },
  '6-new-invoice-three': async (page) => { await page.goto('/sales/invoices/new-items'); await pickBuyer(page); await addLines(page); await pay(page); await up(page); },
  '7-new-invoice-ticket': async (page) => { await page.goto('/sales/invoices/new-items'); await pickBuyer(page); await addLines(page); await page.getByRole('group', { name: PLAIN }).evaluate((n) => n.scrollIntoView({ block: 'start' })); await page.mouse.wheel(0, -100); },
};

for (const [name, show] of Object.entries(SCREENS)) {
  const wanted: Record<string, number[]> = { '2-quick-bill-three': [1366, 768, 320], '4-quick-bill-payment': [1366], '6-new-invoice-three': [1366], '7-new-invoice-ticket': [1366, 320] };
  for (const [width, height] of ([[1366, 768], [768, 1024], [320, 640]] as const).filter(([w]) => wanted[name]?.includes(w))) {
    for (const scheme of ['light'] as const) {
      test(`${name} ${width} ${scheme}`, async ({ page }) => {
        page.on('dialog', (d) => void d.accept());
        await page.addInitScript((s) => { localStorage.setItem('radcore-theme', s); }, scheme);
        // GitHub's machine has no bold in its system font.
        await page.addInitScript(() => { addEventListener('DOMContentLoaded', () => { document.documentElement.style.setProperty('--font-sans', '"Liberation Sans"'); }); });
        await page.setViewportSize({ width, height });
        await show(page);
        await page.waitForTimeout(1500);
        await page.screenshot({ path: `shots/${name}-${width}-${scheme}.png` });
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (wide > 0) console.log(`SIDEWAYS ${name} ${width} ${scheme} ${wide}`);
      });
    }
  }
}
