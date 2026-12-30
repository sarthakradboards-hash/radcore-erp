import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });
const u = randomUUID().slice(0, 4).toUpperCase();
const ITEMS = [`Charger ${u}`, `City scooter with a long name, 48 V ${u}`, `Helmet ${u}`];
const BUYER = `Asha Traders ${u}`;
const SELLER = `Deccan Parts ${u}`;
const origin = () => `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;

async function api<T>(r: APIRequestContext, path: string, data: unknown): Promise<T> {
  const res = await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: origin() } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const r = admin.request;
  const { id: categoryId } = await api<{ id: string }>(r, '/item-categories', { name: `Goods ${u}` });
  for (const [i, name] of ITEMS.entries()) {
    await api(r, '/items', { sku: `S${i}-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '30' });
  }
  for (const [name, kind] of [[BUYER, 'customer'], [SELLER, 'supplier']]) {
    await api(r, '/parties', { name, kinds: [kind], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null,
      addressLine1: '12 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' });
  }
  await admin.close();
});

async function pick(page: Page, box: ReturnType<Page['getByRole']>, name: string) {
  await box.fill(name);
  await page.getByRole('option', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).click();
}

const FORMS = [['quote', '/sales/quotes/new', 'Customer', BUYER], ['order', '/sales/orders/new', 'Customer', BUYER], ['po', '/purchases/orders/new', 'Supplier', SELLER]] as const;
// refusedFirst: press Save before the party is picked. texts: add a section and a note. shots: resize and theme as the picture spec did.
const VARIANTS = [['as-shots', true, true, true], ['no-resize', true, true, false], ['no-texts', true, false, false], ['no-refusal', false, true, false], ['plain', false, false, false]] as const;

for (const [form, url, who, name] of FORMS) {
  for (const [variant, refusedFirst, texts, shots] of VARIANTS) {
    test(`${form} ${variant}`, async ({ page }) => {
      const tag = `PROBE ${test.info().project.name} ${form} ${variant}`;
      const net: string[] = [];
      page.on('response', (r) => { if (r.request().method() !== 'GET') net.push(`${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`); });
      page.on('console', (m) => { if (m.type() === 'error') net.push(`console ${m.text()}`); });
      page.on('pageerror', (e) => net.push(`pageerror ${e.message}`));
      await page.addInitScript(() => {
        const log: string[] = [];
        (window as unknown as { probe: string[] }).probe = log;
        for (const type of ['click', 'submit', 'invalid']) {
          window.addEventListener(type, (e) => {
            const at = e.target as HTMLElement, b = at.closest('button');
            if (type === 'click' && b === null) return;
            const of = (b ?? at) as HTMLButtonElement;
            log.push(`${type} <${of.tagName} type=${of.type ?? ''} disabled=${String(of.disabled ?? '')} aria-disabled=${of.getAttribute('aria-disabled') ?? ''}> ${(of.textContent ?? '').slice(0, 40)}`);
          }, true);
        }
      });
      const state = () => page.evaluate(() => ({
        alerts: [...document.querySelectorAll('[role="alert"]')].map((a) => a.textContent).filter(Boolean),
        refused: [...document.querySelectorAll('[aria-invalid="true"]')].map((e) => {
          const i = e as HTMLInputElement;
          const said = (i.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent).join(' ');
          return `${i.name || i.getAttribute('aria-label') || i.tagName} "${i.value}" in ${i.closest('fieldset')?.querySelector('legend')?.textContent ?? '-'}: ${said}`;
        }),
        values: [...document.querySelectorAll<HTMLInputElement>('#main form input, #main form textarea')].map((i) => `${i.name || i.getAttribute('aria-label') || i.id}=${i.value}`),
      }));
      const save = () => page.getByRole('button', { name: /^(Save|Create)/ }).last();
      await page.goto(url);
      const lines = async () => {
        for (const [i, item] of ITEMS.entries()) {
          if (i > 0) await page.getByRole('button', { name: 'Add a line', exact: true }).click();
          const line = page.getByRole('group', { name: new RegExp(`^Line ${i + 1}\\b`) });
          await pick(page, line.getByRole('combobox', { name: 'Item' }), item);
          await line.getByLabel(/^Rate/).fill(['100.00', '4500000.00', '799.00'][i]!);
        }
        if (!texts) return;
        await page.getByRole('button', { name: 'Add a section' }).click();
        await page.keyboard.type('Accessories');
        await page.getByRole('button', { name: 'Add a note' }).click();
        await page.keyboard.type('Delivered with the charger');
      };
      const resize = async () => {
        if (!shots) return;
        const before = page.viewportSize()!;
        for (const [width, height] of [[1366, 768], [768, 900], [320, 640]] as const) {
          await page.setViewportSize({ width, height });
          for (const s of ['light', 'dark'] as const) await page.emulateMedia({ colorScheme: s });
        }
        await page.setViewportSize(before);
        await page.emulateMedia({ colorScheme: 'light' });
      };
      await lines();
      await resize();
      if (refusedFirst) {
        await save().click();
        await page.waitForTimeout(1000);
        console.log(tag, 'FIRST', JSON.stringify({ ...(await state()), values: undefined }));
        await resize();
      }
      await pick(page, page.getByRole('combobox', { name: who }), name);
      await page.evaluate(() => { (window as unknown as { probe: string[] }).probe.length = 0; });
      net.length = 0;
      console.log(tag, 'BUTTON', JSON.stringify({ name: await save().textContent(), html: (await save().evaluate((e) => e.outerHTML)).slice(0, 200), all: await page.getByRole('button', { name: /^(Save|Create)/ }).allTextContents() }));
      console.log(tag, 'BEFORE', JSON.stringify((await state()).values));
      await save().click();
      await page.waitForTimeout(8000);
      console.log(tag, 'AFTER', JSON.stringify({ url: new URL(page.url()).pathname, net, events: await page.evaluate(() => (window as unknown as { probe?: string[] }).probe ?? null), ...(await state()) }));
    });
  }
}
