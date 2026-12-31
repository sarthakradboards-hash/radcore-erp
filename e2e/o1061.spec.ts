// Test round only (#1061, D-072): a number shared by several customers on Quick bill, as the counter. Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, sql } from './o3.ts';
import { add, behind, fact, from, seed, u } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('counter'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 180_000 });
const say = (what: string, v: unknown) => console.log(`O1061 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const TWO = `91${String(Date.now()).slice(-8)}`, ONE = `92${TWO.slice(2)}`, NONE = `93${TWO.slice(2)}`, OFF = `94${TWO.slice(2)}`;
const LONG = `Asha ${u} Kalyanasundaram Sports and Mobility Traders of Pune and Nashik`, BELA = `Bela ${u}`, CARA = `Cara ${u}`, SUPPLIER = `Dev ${u} supplier only`, GONE = `Esha ${u} switched off`;
const id: Record<string, string> = {};
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!);
  await behind(browser, baseURL!, async (r) => {
    for (const [name, city, phone, kind] of [[LONG, 'Pune', TWO, 'customer'], [BELA, 'Nashik', TWO, 'customer'], [CARA, 'Pune', ONE, 'customer'], [SUPPLIER, 'Pune', OFF, 'supplier'], [GONE, 'Pune', OFF, 'customer']] as const)
      id[name] = (await call<{ id: string }>(r, 'post', '/parties', { name, kinds: [kind], gstin: null, pan: null, composition: false, stateCode: '27', phone, email: null, addressLine1: null, addressLine2: null, city, pincode: null })).id;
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

for (const width of [1366, 390]) test(`1061 two, one and none at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await page.goto('/sales/quick-bill'); await number(page).fill(TWO); await expect(offers(page)).toHaveCount(2); say(`${width} two`, await offers(page).allInnerTexts());
  await expect(offers(page).nth(0)).toHaveText(`A customer with this number exists: ${LONG}, Pune.`); await expect(offers(page).nth(1)).toHaveText(`A customer with this number exists: ${BELA}, Nashik.`);
  expect(await layout(page)).toEqual([]); await page.screenshot({ path: `e2e/shots/o1061-${width}-two.png` });
  // One, then the other: the second press is the one billed.
  await use(page, LONG).click(); await expect(named(page)).toHaveValue(LONG); await use(page, BELA).press('Enter'); await expect(named(page)).toHaveValue(BELA);
  const second = await bill(page); say(`${width} billed`, second); expect(second['id']).toBe(id[BELA]);
  await page.goto('/sales/quick-bill'); await number(page).fill(TWO); await use(page, LONG).click(); await expect(named(page)).toHaveValue(LONG);
  const first = await bill(page); expect(first['id']).toBe(id[LONG]);
  // One customer, written with a country code and a space.
  await page.goto('/sales/quick-bill'); await number(page).fill(`+91 ${ONE.slice(0, 5)} ${ONE.slice(5)}`); await expect(offers(page)).toHaveCount(1); await use(page, CARA).click(); await expect(named(page)).toHaveValue(CARA);
  const one = await bill(page); expect(one['id']).toBe(id[CARA]);
  // None: nothing is offered, and the bill is the walk-in's. A number shared before it leaves no offer behind.
  await page.goto('/sales/quick-bill'); await number(page).fill(TWO); await expect(offers(page)).toHaveCount(2); await number(page).fill(NONE); await expect(offers(page)).toHaveCount(0); await page.waitForTimeout(800); await expect(offers(page)).toHaveCount(0); await expect(named(page)).toHaveValue('');
  const none = await bill(page); say(`${width} with no customer`, none); expect(Object.values(id)).not.toContain(none['id']);
});

test('1061 the same two on the walk-in’s box of a hold, 320 px, and who else is offered', async ({ page, browser, baseURL }) => {
  await page.goto('/sales/quick-bill'); await number(page).fill(TWO); await expect(offers(page)).toHaveCount(2);
  await page.setViewportSize({ width: 320, height: 640 }); expect(await layout(page)).toEqual([]); await expectAccessible(page); await page.screenshot({ path: 'e2e/shots/o1061-320-two.png' });
  await page.setViewportSize({ width: 1366, height: 800 }); await number(page).fill(''); await expect(offers(page)).toHaveCount(0);
  await from(page); await add(page, 'plain'); await expect(fact(page, 'Total')).toHaveText('₹105.00'); await btn(page, 'Go to payment').click();
  const hold = page.getByRole('radio', { name: /^Hold it for approval/ }); say('the counter may hold a walk-in’s balance', await hold.isVisible());
  if (await hold.isVisible()) { await hold.check(); await page.getByRole('group', { name: 'A walk-in who leaves a balance' }).getByLabel('Mobile number').fill(TWO); await expect(offers(page)).toHaveCount(2);
    await use(page, BELA).click(); await page.waitForTimeout(800); await page.screenshot({ path: 'e2e/shots/o1061-hold.png', fullPage: true }); const back = btn(page, 'Back to the items'); if (await back.isVisible()) await back.click(); await expect(named(page)).toHaveValue(BELA); }
  await behind(browser, baseURL!, async (r) => { const res = await r.patch(`/api/parties/${id[GONE]}`, { data: { id: id[GONE], active: false }, headers: { 'idempotency-key': crypto.randomUUID(), origin: baseURL! } }); say('switched off', res.status()); });
  await page.goto('/sales/quick-bill'); await number(page).fill(OFF); await page.waitForTimeout(1500); say('offered for a supplier only and a customer switched off', await offers(page).allInnerTexts());
});
