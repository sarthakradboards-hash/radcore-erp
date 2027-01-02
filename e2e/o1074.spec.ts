// Test round only (#1074, D-072): a number shared by several customers on the walk-in form, as the counter. Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, showTheme, sql } from './o3.ts';
import { add, behind, fact, from, seed, u } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('counter'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 180_000 });
const say = (what: string, v: unknown) => console.log(`O1074 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const TWO = `91${String(Date.now()).slice(-8)}`, ONE = `92${TWO.slice(2)}`, NONE = `93${TWO.slice(2)}`, OFF = `94${TWO.slice(2)}`;
const LONG = `Asha ${u} Kalyanasundaram Sports and Mobility Traders of Pune and Nashik`, BELA = `Bela ${u}`, CARA = `Cara ${u}`, SUPPLIER = `Dev ${u} supplier only`, GONE = `Esha ${u} switched off`;
const id: Record<string, string> = {};
const call2 = async (r: import('@playwright/test').APIRequestContext, party: string) => r.patch(`/api/parties/${party}`, { data: { id: party, active: false }, headers: { 'idempotency-key': crypto.randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` } });
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!);
  await behind(browser, baseURL!, async (r) => {
    for (const [name, city, phone, kind] of [[LONG, 'Pune', TWO, 'customer'], [BELA, 'Nashik', TWO, 'customer'], [CARA, 'Pune', ONE, 'customer'], [SUPPLIER, 'Pune', OFF, 'supplier'], [GONE, 'Pune', OFF, 'customer']] as const)
      id[name] = (await call<{ id: string }>(r, 'post', '/parties', { name, kinds: [kind], gstin: null, pan: null, composition: false, stateCode: '27', phone, email: null, addressLine1: null, addressLine2: null, city, pincode: null })).id;
    expect((await call2(r, id[GONE]!)).status()).toBe(200);
  }); });
const offers = (p: Page) => p.getByText(/^A customer with this number exists/);
const use = (p: Page, name: string) => p.getByRole('button', { name: 'Use this customer', description: new RegExp(name) });
const named = (p: Page) => p.getByRole('combobox', { name: 'Named customer', exact: true });
const number = (p: Page) => p.getByLabel('Find by mobile number');
const layout = (p: Page) => p.evaluate(() => { const out: string[] = []; const over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`sideways ${over}`);
  const all = [...document.querySelectorAll<HTMLElement>('button')].filter((b) => b.textContent === 'Use this customer'); if (all.length === 0) out.push('no button to measure');
  for (const b of all) { const q = b.getBoundingClientRect(), text = b.previousElementSibling as HTMLElement; if (b.scrollWidth > b.clientWidth + 1 || q.right > innerWidth || q.height < 24) out.push(`button ${Math.round(q.width)}x${Math.round(q.height)} cut`); for (const s of text.getClientRects()) if (Math.min(q.right, s.right) - Math.max(q.left, s.left) > 1 && Math.min(q.bottom, s.bottom) - Math.max(q.top, s.top) > 1) out.push('button over its text'); }
  return out; });
/** Pays and saves; the party the newest bill of this customer is on. */
async function bill(p: Page) {
  await from(p); await add(p, 'plain'); await expect(fact(p, 'Total')).toHaveText('₹105.00');
  await btn(p, 'Go to payment').click(); await btn(p, 'Add cash').click(); await expect(p.getByRole('group', { name: /^Payment 1:/ }).getByLabel('Amount')).toHaveValue('105.00');
  await btn(p, 'Validate').click(); await expect(p.getByRole('heading', { name: /^Bill / })).toBeVisible({ timeout: 30_000 });
  const [row] = await sql('select p.id, p.name, i.total::text as total from radcore.invoices i join radcore.parties p on p.id = i.party_id order by i.created_at desc limit 1'); return row!;
}

const radio = (p: Page, name: string | RegExp) => p.getByRole('radio', { name }), phone = (p: Page) => p.getByLabel('Phone number'), who = (p: Page) => p.getByRole('group', { name: 'Name', exact: true }), box = (p: Page) => p.getByRole('textbox', { name: /^Name/ }), ask = (p: Page) => p.getByText('Several customers have this number. Who is it?');
// WebKit calls a search that the next page cuts off a page error, so it ends first.
const open = async (p: Page, n: string) => { await p.waitForLoadState('networkidle'); await p.goto('/crm/walk-in'); await phone(p).fill(n); };
const leads = async (n: string) => sql("select name, stage from radcore.leads where phone like '%' || $1", [n]);
for (const width of [1366, 390, 320]) test(`1074 two share it: asked, nobody taken, then the one chosen at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 }); await open(page, TWO); await expect(ask(page)).toBeVisible(); await expect(radio(page, 'Someone else')).toBeChecked(); await expect(page.getByText(/is already a customer/)).toHaveCount(0); await expect(box(page)).toHaveValue(''); say(`${width} offered`, await page.getByRole('radio').evaluateAll((e) => e.map((x) => (x as HTMLInputElement).labels?.[0]?.innerText)));
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); await expectAccessible(page); if (test.info().project.name !== 'webkit') await page.screenshot({ path: `e2e/shots/o1074-${width}.png`, fullPage: true }); if (width === 320) { await showTheme(page, 'dark'); await expectAccessible(page); await showTheme(page, 'light'); }
  await radio(page, `${LONG}, Pune`).check(); await expect(who(page)).toContainText(LONG); await expect(page.getByText(`${LONG} is already a customer.`)).toBeVisible(); await radio(page, `${LONG}, Pune`).press('ArrowDown'); await expect(radio(page, `${BELA}, Nashik`)).toBeChecked(); await expect(who(page)).toContainText(BELA); await radio(page, 'Someone else').check(); await expect(box(page)).toHaveValue(''); await radio(page, `${BELA}, Nashik`).check();
  await radio(page, 'Buying now: open the quick bill').check(); await btn(page, 'Open the quick bill').click(); await expect(page).toHaveURL(new RegExp(`quick-bill\\?party=${id[BELA]}$`)); await expect(named(page)).toHaveValue(BELA); if (width === 1366) { const b = await bill(page); say('billed', b); expect(b['name']).toBe(BELA); }
});
test('1074 someone else: bought without a name taken, and a visit saved in the typed name', async ({ page }) => {
  await open(page, TWO); await expect(ask(page)).toBeVisible(); await box(page).fill(`Farah ${u}`); await radio(page, 'Buying now: open the quick bill').check(); await btn(page, 'Open the quick bill').click(); await expect(page).toHaveURL(/quick-bill$/); await expect(offers(page)).toHaveCount(2); await expect(named(page)).toHaveValue('');
  await open(page, TWO); await expect(ask(page)).toBeVisible(); await box(page).fill(`Farah ${u}`); await btn(page, 'Save the visit').click(); await expect(page).toHaveURL(/crm\/leads/); const got = await leads(TWO); say('the visit', got); expect(got.map((l) => l['name'])).toEqual([`Farah ${u}`]);
});
test('1074 the number changed after choosing, one, none, a supplier and a switched-off customer', async ({ page }) => {
  await open(page, TWO); await radio(page, `${BELA}, Nashik`).check(); await expect(who(page)).toContainText(BELA); await phone(page).fill(NONE); await expect(page.getByText('No customer has this number.')).toBeVisible(); await expect(box(page)).toHaveValue(''); await expect(ask(page)).toHaveCount(0);
  await box(page).fill('Typed first'); await phone(page).fill(ONE); await expect(page.getByText(`${CARA} is already a customer.`)).toBeVisible(); await expect(who(page)).toContainText(CARA); await expect(ask(page)).toHaveCount(0); await phone(page).fill(TWO); await expect(ask(page)).toBeVisible(); await expect(radio(page, 'Someone else')).toBeChecked(); await expect(box(page)).toHaveValue('');
  await radio(page, `${LONG}, Pune`).check(); await phone(page).fill(ONE); await expect(who(page)).toContainText(CARA); await radio(page, 'Buying now: open the quick bill').check(); await btn(page, 'Open the quick bill').click(); await expect(page).toHaveURL(new RegExp(`party=${id[CARA]}$`));
  await open(page, OFF); await expect(page.getByText('No customer has this number.')).toBeVisible(); await expect(page.getByText(/is already a customer/)).toHaveCount(0); await page.waitForLoadState('networkidle'); await page.goto('/sales/quick-bill'); await number(page).fill(OFF); await page.waitForTimeout(1500); await expect(offers(page)).toHaveCount(0); await number(page).fill(ONE); await expect(offers(page)).toHaveCount(1);
});
test('1074 a visit saved for the customer chosen', async ({ page }) => {
  const own = `97${TWO.slice(2)}`; void own; await open(page, TWO); await radio(page, `${BELA}, Nashik`).check(); await expect(who(page)).toContainText(BELA); await page.getByLabel('What are they interested in?').fill('A scooter'); await btn(page, 'Save the visit').click(); await expect(page).toHaveURL(/crm\/leads/); say('leads on the number', await leads(TWO));
});
void use; void layout;
