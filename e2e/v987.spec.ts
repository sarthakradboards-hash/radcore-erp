// Test round only, never merged (RAD-277, #987; and the order page's facts on dev). Made-up data.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { contractFor, fake, loadContracts } from './fakes924.ts';
import { focused, main, sql } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

test.use({ expectedStatuses: [409], actionTimeout: 20_000 });
const N = (what: string, v: unknown) => console.log(`V987 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const contracts = await loadContracts();
const own = 'abcdefghij'[Number(process.env['TEST_PARALLEL_INDEX'] ?? 0)], ALL = `x_undo_all_${own}`;
type Cookies = Parameters<ReturnType<Page['context']>['addCookies']>[0];
let all: Cookies;
test.beforeAll(async ({ baseURL }) => {
  await seedRole(ALL, `E2E ${ALL}`, (await sql('select distinct permission from radcore.role_grants order by 1')).map((r) => String(r['permission'])));
  const a = await apiSignIn(baseURL!, (await seedPerson(ALL)).email); all = (await a.storageState()).cookies as Cookies; await a.dispose();
});
test.beforeEach(async ({ page }) => { /* a typed reason asks before Escape closes: yes, leave */ page.on('dialog', (d) => void d.accept()); await page.context().addCookies(all); });

for (const width of [320, 1366]) test(`987 where the cursor goes when "Undo the import" closes, ${width} px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 740 }); const made = fake(contractFor(contracts, '/sales/settlement-imports')!.output) as { items: Record<string, unknown>[] }; /* the same ids at every read */ let undone = false, answer = 409, asked = 0;
  await page.route(/\/api\/sales\/settlement-imports(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const body = structuredClone(made);
    body.items.forEach((r, i) => { r['status'] = i === 0 && undone ? 'undone' : 'imported'; r['filename'] = `card-${i}.csv`; }); return route.fulfill({ json: body });
  });
  await page.route(/\/api\/sales\/settlement-imports\/[^/]+\/undo/, async (route) => {
    asked += 1; if (answer === 409) return route.fulfill({ status: 409, json: { code: 'bank_matched', message: 'matched', issues: [], requestId: 'req_e2e' } });
    undone = true; return route.fulfill({ json: { leftBookedByHand: 0 } });
  });
  await page.goto('/accounts/bank'); const undo = main(page).getByRole('button', { name: 'Undo the import card-0.csv' }), other = main(page).getByRole('button', { name: 'Undo the import card-1.csv' }), box = page.getByRole('dialog');
  const status = main(page).locator('section[aria-labelledby="settle-list-h"] > [role="status"]');
  const leaves: [string, () => Promise<void>][] = [['Escape', () => page.keyboard.press('Escape')], ['Keep it by keyboard', () => box.getByRole('button', { name: 'Keep it' }).press('Enter')], ['Keep it by mouse', () => box.getByRole('button', { name: 'Keep it' }).click()]];
  const seen: string[] = [];
  for (const [how, leave] of leaves) for (const b of [undo, other]) {
    await b.focus(); await page.keyboard.press('Enter'); await expect(box).toBeVisible(); await leave(); await expect(box).toHaveCount(0); await expect(b, how).toBeFocused(); await page.waitForTimeout(300); await expect(b, `${how}, a moment later`).toBeFocused(); seen.push(how);
  }
  // Reason left empty: nothing is sent, so leaving still goes back to the button.
  await undo.press('Enter'); await box.getByRole('button', { name: 'Undo', exact: true }).click(); await expect(box).toBeVisible(); expect(asked).toBe(0); await page.keyboard.press('Escape'); await expect(box).toHaveCount(0); await expect(undo).toBeFocused();
  // Refused: the box says why; leaving it goes to the status line.
  await undo.press('Enter'); await box.getByLabel('Reason').fill('E2E: wrong kind'); await box.getByRole('button', { name: 'Undo', exact: true }).click(); await expect(box).toContainText('matched to a bank statement line'); expect(asked).toBe(1);
  await page.keyboard.press('Escape'); await expect(box).toHaveCount(0); await expect(status).toBeFocused();
  // A refusal is forgotten the next time the box opens.
  await undo.press('Enter'); await expect(box).toBeVisible(); await page.keyboard.press('Escape'); await expect(box).toHaveCount(0); await expect(undo).toBeFocused();
  // Done: the button goes, so the cursor goes to the line that says it.
  answer = 200; await undo.press('Enter'); await box.getByLabel('Reason').fill('E2E: wrong kind'); await box.getByRole('button', { name: 'Undo', exact: true }).click(); await expect(box).toHaveCount(0); await expect(undo).toHaveCount(0); await expect(status).not.toBeEmpty(); await expect(status).toBeFocused();
  N(`${width}`, { seen, status: await status.innerText(), focused: await focused(page) });
});

for (const width of [320, 1366]) test(`987 where the cursor goes when "Close payout" closes, ${width} px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 740 }); const made = fake(contractFor(contracts, '/bank/held-payouts')!.output) as { items: Record<string, unknown>[] }; let closed = false, answer = 409, asked = 0;
  await page.route(/\/api\/bank\/held-payouts(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const body = structuredClone(made);
    body.items = body.items.slice(0, 2); body.items.forEach((r, i) => { r['reference'] = `E2E-HELD-${i}`; }); if (closed) body.items.shift(); return route.fulfill({ json: body });
  });
  await page.route(/\/api\/bank\/held-payouts\/[^/]+\/close/, async (route) => {
    asked += 1; if (answer === 409) return route.fulfill({ status: 409, json: { code: 'wrong_status', message: 'closed', issues: [], requestId: 'req_e2e' } });
    closed = true; return route.fulfill({ json: {} });
  });
  await page.goto('/accounts/bank'); const button = (i: number) => main(page).getByRole('button', { name: `Close payout E2E-HELD-${i}` }), box = page.getByRole('dialog'), send = box.getByRole('button', { name: 'Close payout', exact: true });
  const status = main(page).locator('section[aria-labelledby="held-payouts-h"] > [role="status"]');
  for (const [how, leave] of [['Escape', () => page.keyboard.press('Escape')], ['Keep it by keyboard', () => box.getByRole('button', { name: 'Keep it' }).press('Enter')], ['Keep it by mouse', () => box.getByRole('button', { name: 'Keep it' }).click()]] as const) for (const i of [0, 1]) {
    await button(i).press('Enter'); await expect(box).toBeVisible(); await leave(); await expect(box).toHaveCount(0); await expect(button(i), how).toBeFocused(); await page.waitForTimeout(300); await expect(button(i), `${how}, a moment later`).toBeFocused();
  }
  await button(0).press('Enter'); await send.click(); await expect(box).toBeVisible(); expect(asked).toBe(0); await page.keyboard.press('Escape'); await expect(box).toHaveCount(0); await expect(button(0)).toBeFocused();
  await button(0).press('Enter'); await box.getByLabel('Reason').fill('E2E: by hand'); await send.click(); await expect.poll(() => asked).toBe(1); await expect(box.getByRole('alert').first()).toBeVisible();
  N(`close refused ${width}`, await box.getByRole('alert').first().innerText()); await page.keyboard.press('Escape'); await expect(box).toHaveCount(0); await expect(status).toBeFocused();
  await button(0).press('Enter'); await expect(box).toBeVisible(); await page.keyboard.press('Escape'); await expect(box).toHaveCount(0); await expect(button(0)).toBeFocused();
  answer = 200; await button(0).press('Enter'); await box.getByLabel('Reason').fill('E2E: by hand'); await send.click(); await expect(box).toHaveCount(0); await expect(button(0)).toHaveCount(0); await expect(status).not.toBeEmpty(); await expect(status).toBeFocused();
  N(`close ${width}`, { status: await status.innerText(), focused: await focused(page) });
});

// Not a check of #987: names what makes the order page wide, on dev without #924 (RAD-277).
