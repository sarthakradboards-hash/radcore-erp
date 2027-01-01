// Test round only (#1174: a short number makes no customer; a radio beside a long name keeps its size). Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, call, main, showTheme, sql } from './o3.ts';
import { behind, seed, u } from './o250.ts';
test.use({ actionTimeout: 15_000, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 180_000 });
const say = (what: string, v: unknown) => console.log(`O1174 ${what} => ${JSON.stringify(v)}`);
const TWO = `91${String(Date.now()).slice(-8)}`, NINE = `93${TWO.slice(2)}`.slice(0, 9), LONG = `Bela ${u} Enterprises and Sporting Goods Distributors Private Limited`, WORD = `Chitra${u}${'enterprisesandsportinggoods'.repeat(3)}`;
const count = async () => Number((await sql('select count(*)::int n from radcore.parties'))[0]!['n']);
const party = (p: Page) => p.getByRole('dialog', { name: 'New party' });
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!);
  await behind(browser, baseURL!, async (r) => { for (const name of [`Asha ${u}`, LONG, WORD]) await call(r, 'post', '/parties', { name, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: TWO, email: null, addressLine1: null, addressLine2: null, city: 'Pune', pincode: null }); }); });
/** A short number and Enter: nothing saved, and New party holds it under Phone. */
async function enter(p: Page, where: string, path: string, label: string, number: string, quickly = false) {
  const before = await count(); await p.goto(path); const c = p.getByRole('combobox', { name: label, exact: true }); await c.click();
  if (quickly) { await c.pressSequentially(number, { delay: 15 }); await c.press('Enter'); } else { await c.fill(number); await expect(p.getByRole('option', { name: 'Create and edit…' })).toBeVisible(); await expect(p.getByRole('option', { name: /^Create “/ })).toHaveCount(0); await c.press('Enter'); }
  await p.waitForTimeout(1500); const open = await party(p).count(), phone = party(p).getByLabel('Phone', { exact: true }), name = party(p).getByLabel('Name', { exact: true });
  say(`${where}, ${number}${quickly ? ', at once' : ''}`, { dialog: open, phone: open ? await phone.inputValue() : null, name: open ? await name.inputValue() : null, made: await count() - before });
  expect(await count(), where).toBe(before); if (!quickly) { await expect(phone).toHaveValue(number); await expect(name).toHaveValue(''); }
}
test('1174 nine digits and Enter, in every box that makes a customer or a supplier, as admin', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'admin');
  for (const [where, path, label] of [['quote', '/sales/quotes/new', 'Customer'], ['order', '/sales/orders/new', 'Customer'], ['new invoice', '/sales/invoices/new-items', 'Customer'], ['quick bill', '/sales/quick-bill', 'Named customer'], ['purchase order', '/purchases/orders/new', 'Supplier'], ['purchase bill', '/purchases/bills/new', 'Supplier']] as const) { await enter(page, where, path, label, NINE); await enter(page, where, path, label, NINE, true); }
  for (const other of ['246810', `+91 ${NINE.slice(0, 5)} ${NINE.slice(5)}`, '24-68-10', `${NINE}1234`]) await enter(page, 'quote', '/sales/quotes/new', 'Customer', other);
  // The half number is then refused where it stands, and nothing is saved until it is whole.
  await enter(page, 'quote', '/sales/quotes/new', 'Customer', NINE); const before = await count(), d = party(page); await d.getByLabel('Name', { exact: true }).fill(`Newly ${u}`); await d.getByLabel('State', { exact: true }).selectOption('27'); await d.getByRole('button', { name: 'Save party' }).click(); await expect(d.getByLabel('Phone', { exact: true })).toHaveAttribute('aria-invalid', 'true'); say('saving nine digits', await d.locator('.kit-field-error, [role="alert"]').allInnerTexts()); expect(await count()).toBe(before);
  await d.getByLabel('Phone', { exact: true }).fill(`${NINE}7`); await d.getByRole('button', { name: 'Save party' }).click(); await expect(d).toHaveCount(0); await expect(page.getByRole('combobox', { name: 'Customer', exact: true })).toHaveValue(`Newly ${u}`); expect(await count()).toBe(before + 1);
});
test('1174 a real name with a number in it, and a short one, are still made in one press', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'admin'); for (const name of [`Shop 24 ${u}`, `9876543 ${u}x`, `24${String(Date.now()).slice(-3)}`]) {
    await page.goto('/sales/quotes/new'); const c = page.getByRole('combobox', { name: 'Customer', exact: true }); await c.fill(name); await expect(page.getByRole('option', { name: `Create “${name}”` })).toBeVisible(); await c.press('Enter');
    await expect.poll(async () => (await sql('select count(*)::int n from radcore.parties where name = $1', [name]))[0]!['n'], name).toBe(1); await expect(c).toHaveValue(name); }
});
test('1174 who may not save in one press: the counter and sales', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'counter'); await enter(page, 'counter, quick bill', '/sales/quick-bill', 'Named customer', NINE); await page.context().clearCookies(); await as(page, baseURL!, 'sales'); await enter(page, 'sales, quote', '/sales/quotes/new', 'Customer', NINE);
});
/** Every radio on the page: its size, and whether it or its words leave the screen. */
const radios = (p: Page) => p.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('#main input[type="radio"], [role="dialog"] input[type="radio"]')].filter((e) => e.checkVisibility()).map((e) => { const r = e.getBoundingClientRect(), l = e.closest('label')!.getBoundingClientRect(); return { says: (e.closest('label')!.textContent ?? '').slice(0, 24), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, out: l.right > document.documentElement.clientWidth + 0.5 }; }));
test('1174 radios keep their size beside long names, on a phone and wider, light and dark', async ({ page, baseURL }, info) => {
  await as(page, baseURL!, 'sales'); await page.goto('/crm/walk-in'); await page.getByLabel('Phone number').fill(TWO); await expect(page.getByRole('radio', { name: 'Someone else' })).toBeChecked();
  for (const width of [320, 360, 390, 768, 1366]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(150); const all = await radios(page), side = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); say(`walk-in, ${width}`, { all, side }); expect(all.length).toBeGreaterThanOrEqual(7); expect(all.filter((r) => r.w < 20 || r.h < 20 || r.out)).toEqual([]); expect(side).toBeLessThanOrEqual(0); }
  await page.setViewportSize({ width: 320, height: 800 }); for (const theme of ['light', 'dark'] as const) { await showTheme(page, theme); await expectAccessible(page); await page.getByRole('radio', { name: new RegExp(`^Bela ${u}`) }).scrollIntoViewIfNeeded(); await page.screenshot({ path: `e2e/shots/o1174-${info.project.name}-${theme}-320.png` }); }
  const bela = page.getByRole('radio', { name: new RegExp(`^Bela ${u}`) }); await main(page).getByText(LONG, { exact: false }).first().click(); await expect(bela).toBeChecked();
  await page.context().clearCookies(); await as(page, baseURL!, 'admin'); for (const path of ['/stock/adjustments/new', '/crm/walk-in']) { await page.goto(path); await page.waitForTimeout(1500); const all = await radios(page); say(`${path}, 320`, all); expect(all.filter((r) => r.w < 20 || r.h < 20 || r.out)).toEqual([]); }
});
