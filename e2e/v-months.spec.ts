// Test round only, never merged (RAD-277, months in words): every changed screen says a month in words at four widths, and a wrong or
// half-typed month is refused in words, by mouse and by keyboard. Made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Locator, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSession, changePerson, lastMonth, seedBooksOpen, seedCompany, seedNoAddressRow, seedPaidEmployee, seedPaidMonth, seedEmployee, seedPayrollReset, seedPerson, seedSetting, seedStatutoryConfirmed, seedUnconfirmedEmployee, type Person } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.describe.configure({ timeout: 180_000 });
test.use({ actionTimeout: 20_000 });
const WIDTHS = [1366, 768, 390, 320];
const u = randomBytes(3).toString('hex').toUpperCase();
const today = indiaDate(new Date());
// Written out here, not read from the app: a wrong table there must not agree with itself.
const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const words = (m: string) => `${NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const back = (n: number) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - n, 1)).toISOString().slice(0, 7);
const FILED = back(2), PAY = lastMonth(), SLIP = '2032-09'; // September: the longest name
const N = (what: string, v: unknown) => console.log(`VM ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const main = (p: Page) => p.locator('main');
const at = (p: Page) => p.evaluate(() => { const a = document.activeElement as HTMLElement | null; return a === null || a === document.body ? 'BODY' : `${a.tagName} ${a.getAttribute('name') ?? a.getAttribute('aria-label') ?? (a.textContent ?? '').trim().slice(0, 60)}`; });
async function ready(page: Page, path: string) {
  await page.goto(path);
  await page.waitForFunction(() => Object.keys(document.querySelector('main') ?? {}).some((k) => k.startsWith('__reactFiber')));
}
async function as(page: Page, baseURL: string, who: Person) {
  const a = await apiSession(baseURL, who.email); await changePerson(page, (await a.storageState()).cookies); await a.dispose();
}
/** Months still written YYYY-MM, in the words shown or in a name only a screen reader hears. The boxes' own hint is meant to say it. */
const raw = (page: Page) => page.evaluate(() => {
  const month = /(?<![\d-])20\d\d-(0[1-9]|1[0-2])(?![\d-])/, found: string[] = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) {
    if (n.parentElement?.closest('script, style, noscript') || /for example 2026-10/.test(n.textContent ?? '')) continue;
    if (month.test(n.textContent ?? '')) found.push(`text: ${n.textContent}`);
  }
  for (const e of document.querySelectorAll('[aria-label], [title], [alt]')) for (const a of ['aria-label', 'title', 'alt']) if (month.test(e.getAttribute(a) ?? '')) found.push(`${a}: ${e.getAttribute(a)}`);
  if (month.test(document.title)) found.push(`page title: ${document.title}`);
  return found;
});
/** What `inside` says at each width: nothing sideways, no raw month, no "Invalid Date", and axe clean at the widest and narrowest. */
async function look(page: Page, name: string, inside?: Locator) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} at ${width}: sideways`).toBeLessThanOrEqual(0);
    expect(await raw(page), `${name} at ${width}: months not in words`).toEqual([]);
    await expect(page.locator('body')).not.toContainText(/Invalid Date|undefined|NaN/);
    if (inside !== undefined) {
      const box = (await inside.boundingBox())!;
      expect(box.x, `${name} at ${width}: left`).toBeGreaterThanOrEqual(-0.5); expect(box.x + box.width, `${name} at ${width}: right`).toBeLessThanOrEqual(width + 0.5);
    }
    if (width === 1366 || width === 320) await expectAccessible(page);
  }
  await page.setViewportSize({ width: 1366, height: 800 });
}
const post = async (baseURL: string, who: Person, path: string, data: object) => {
  const a = await apiSession(baseURL, who.email);
  try { const r = await a.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL).origin } }); expect(r.status(), `${path}: ${await r.text()}`).toBe(200); return (await r.json()) as { id: string }; } finally { await a.dispose(); }
};

test.describe('GST', () => {
  test.describe.configure({ mode: 'default', timeout: 180_000 });
  test.use({ expectedStatuses: [409, 422] });
  let accounts: Person, owner: Person;
  test.beforeAll(async () => {
    await seedCompany(); await openYearFor(`${FILED}-01`); await openYearFor(today); await seedSetting('gst.filing_start', FILED);
    accounts = await seedPerson('accounts', { name: `Month Accounts ${u}` }); owner = await seedPerson('owner', { name: `Month Owner ${u}` });
  });
  test('m1 GSTR-1 and GSTR-3B say the month in words, and what is added is announced in words', async ({ page, baseURL }) => {
    await as(page, baseURL!, accounts);
    await ready(page, `/accounts/gst/gstr1?month=${FILED}`);
    await expect(page.getByRole('button', { name: `Download the GSTR-1 file for ${words(FILED)}`, exact: true })).toBeVisible(); await look(page, 'GSTR-1');
    await ready(page, `/accounts/gst/gstr3b?month=${FILED}`);
    await expect(main(page)).toContainText(`No credit is reversed or reclaimed for ${words(FILED)}.`);
    const add = page.getByRole('region', { name: `Add a reversal or reclaim for ${words(FILED)}`, exact: true });
    await add.getByLabel('CGST', { exact: true }).fill('90'); await add.getByLabel('SGST', { exact: true }).fill('90'); await add.getByLabel('Reason', { exact: true }).fill(`Made up ${u}`);
    await add.getByRole('button', { name: 'Add it', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: `Added to ${words(FILED)}.` }).first()).toBeAttached();
    await expect.poll(() => at(page)).toContain(`Add a reversal or reclaim for ${words(FILED)}`);
    await expect(page.getByRole('table', { name: `Reversals and reclaims for ${words(FILED)}` })).toContainText(`Made up ${u}`); await look(page, 'GSTR-3B');
    // Taken off again, so the return below stands on nothing.
    await page.getByRole('button', { name: 'Remove adjustment 1' }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(main(page)).toContainText(`No credit is reversed or reclaimed for ${words(FILED)}.`);
  });
  test('m2 a return marked filed, its undo and both approval screens say the month in words', async ({ page, baseURL }) => {
    await as(page, baseURL!, accounts); await ready(page, '/accounts/gst/filings');
    const form = page.getByRole('region', { name: 'Mark a return filed' }), box = form.getByLabel('Month', { exact: true });
    await expect(box).toHaveValue(back(1)); await box.fill(FILED); await form.getByLabel('ARN', { exact: true }).fill(`AA27${u}0009`);
    await form.getByRole('button', { name: 'Mark as filed' }).click();
    await expect(page.getByRole('status').filter({ hasText: `GSTR-1 for ${words(FILED)} is marked filed.` }).first()).toBeAttached();
    const row = page.getByRole('table', { name: 'Returns marked filed' }).getByRole('row').filter({ hasText: words(FILED) }); await expect(row).toHaveCount(1); await look(page, 'filings');
    await page.getByRole('button', { name: `Ask to undo GSTR-1 for ${words(FILED)}`, exact: true }).click();
    const d = page.getByRole('dialog', { name: `Ask to undo GSTR-1 for ${words(FILED)}`, exact: true }); await expect(d).toBeVisible(); await look(page, 'undo dialog', d);
    await d.getByLabel('Reason', { exact: true }).fill(`Made-up reason ${u}`); await d.getByRole('button', { name: 'Send the request' }).click(); await expect(d).toBeHidden();
    await as(page, baseURL!, owner); await ready(page, '/accounts/gst/filings/approvals');
    await page.getByRole('button', { name: new RegExp(`Month Accounts ${u}`) }).first().click();
    const facts = page.locator('dl[aria-label="What approving it does"]'); await expect(facts).toContainText(words(FILED)); await look(page, 'filing undo approval');
    await ready(page, '/approvals'); await expect(main(page)).toContainText(words(FILED)); await look(page, 'Approvals');
    // Not part of the change: only written down, for a follow-up.
    for (const p of ['/admin/settings', '/admin/audit']) { await ready(page, p); await page.waitForLoadState('networkidle'); N(`${p} still says`, (await raw(page)).slice(0, 10)); }
  });
  for (const [name, path, press] of [['GSTR-1', '/accounts/gst/gstr1', 'Show'], ['GSTR-3B', '/accounts/gst/gstr3b', 'Show'], ['mark filed', '/accounts/gst/filings', 'Mark as filed']] as const)
    for (const how of ['the button', 'Enter'] as const) test(`m3 ${name}: a wrong or half-typed month is refused in words with ${how}, nothing is sent, and a right one then goes`, async ({ page, baseURL, browserName }) => {
      await as(page, baseURL!, accounts); await ready(page, `${path}?month=${FILED}`);
      const box = main(page).getByLabel('Month', { exact: true }), sent: string[] = []; await expect(box).toHaveValue(/^\d{4}-\d{2}$/); const before = page.url();
      page.on('request', (r) => { if (r.method() !== 'GET' && /\/api\/gst\//.test(r.url())) sent.push(r.url()); });
      const go = async () => { if (how === 'Enter') { await box.focus(); await page.keyboard.press('Enter'); } else await page.getByRole('button', { name: press, exact: true }).click(); };
      const refused = async (what: string) => {
        await go(); await expect(box, what).toHaveAttribute('aria-invalid', 'true');
        const says = await box.evaluate((e) => (e.getAttribute('aria-describedby') ?? '').split(' ').filter((i) => i.endsWith('-error')).map((i) => document.getElementById(i)?.textContent).join(' '));
        N(`${name} ${how} ${what}`, says); expect(says.trim(), what).not.toBe(''); await expect(box, what).toBeFocused(); expect(page.url(), what).toBe(before); expect(sent, what).toEqual([]); return says;
      };
      const native = await box.evaluate((e: HTMLInputElement) => e.type === 'month'); N(`${name}: the browser's own month box`, native); expect(native).toBe(browserName === 'chromium');
      if (native) {
        // The month's part emptied, then the year's, then both: only the first two are half a month.
        await box.focus(); await page.keyboard.press('Backspace'); expect(await refused('no month part')).toContain('Type both the month and the year.');
        await box.fill(FILED); await box.focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('Backspace'); expect(await refused('no year part')).toContain('Type both the month and the year.');
        await box.fill(''); await refused('empty');
      } else for (const wrong of ['2026-1', '2026-13', '2026-00', '10-2026', 'October 2026', 'abc', '2026-10-01', '']) { await box.fill(wrong); await refused(`"${wrong}"`); }
      for (const width of [320, 390, 768]) { await page.setViewportSize({ width, height: 800 }); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `refused at ${width}`).toBeLessThanOrEqual(0); }
      await expectAccessible(page); await box.fill(back(3));
      if (press === 'Show') { await go(); await expect(page).toHaveURL(new RegExp(`month=${back(3)}`)); await expect(main(page)).toContainText(words(back(3))); await expect(box).not.toHaveAttribute('aria-invalid', 'true'); }
      else await expect(box).not.toHaveAttribute('aria-invalid', 'true');
    });
  test('m4 keyboard only: a month typed digit by digit is shown', async ({ page, baseURL, browserName }) => {
    await as(page, baseURL!, accounts); await ready(page, '/accounts/gst/gstr1'); const box = main(page).getByLabel('Month', { exact: true }); await expect(box).toHaveValue(back(1));
    await page.getByRole('heading', { level: 1 }).evaluate((h) => { h.setAttribute('tabindex', '-1'); (h as HTMLElement).focus(); });
    for (let i = 0; i < 25 && !(await box.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
    await expect(box).toBeFocused();
    if (browserName === 'chromium') { await page.keyboard.type(NAMES[Number(FILED.slice(5)) - 1]!.slice(0, 3)); N('after the month name', [await box.inputValue(), await at(page)]); await page.keyboard.press('ArrowRight'); await page.keyboard.type(FILED.slice(0, 4)); }
    else { await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.type(FILED); }
    await expect(box).toHaveValue(FILED); await page.keyboard.press('Enter'); await expect(page).toHaveURL(new RegExp(`month=${FILED}`)); N('after Enter', await at(page)); await expect.poll(() => at(page)).not.toBe('BODY');
    await expect(page.getByRole('button', { name: `Download the GSTR-1 file for ${words(FILED)}`, exact: true })).toBeVisible();
  });
  test('m5 a bad month in the address falls back to last month', async ({ page, baseURL }) => {
    await as(page, baseURL!, accounts);
    for (const bad of ['abc', '2026-13', '2026-1', '2026', '']) for (const p of ['gstr1', 'gstr3b']) { await ready(page, `/accounts/gst/${p}?month=${bad}`); await expect(main(page).getByLabel('Month', { exact: true })).toHaveValue(back(1)); await expect(main(page)).toContainText(words(back(1))); }
  });
});

test.describe('payroll', () => {
  test.describe.configure({ mode: 'serial', timeout: 240_000 });
  test.use({ expectedStatuses: [422] });
  let maker: Person, owner: Person, payer: Person, worker: Person, slipper: Person, workerId = '', slipId = '';
  test.beforeAll(async ({ baseURL }) => {
    test.setTimeout(240_000);
    maker = await seedPerson('admin', { name: `Month Maker ${u}` }); owner = await seedPerson('owner', { name: `Month Owner Two ${u}` }); payer = await seedPerson('admin', { name: `Month Payer ${u}` });
    worker = await seedPerson('stores', { name: `Month Worker With A Long Name ${u}` }); workerId = await seedPaidEmployee(worker, '31000.00', PAY);
    slipper = await seedPerson('stores', { name: `Month Slip ${u}` }); const own = await seedEmployee(slipper), other = await seedUnconfirmedEmployee(`Month Erin ${u}`, `erin-${u.toLowerCase()}@example.in`);
    const slips = await seedPaidMonth(SLIP, [{ employeeId: own, net: '31000.50', account: true }, { employeeId: other, net: '10000.00', account: false }]); slipId = slips[0]!; await seedNoAddressRow(slips[1]!);
    await seedPayrollReset(PAY); await seedSetting('hr.rules_confirmed', true); await seedStatutoryConfirmed(); await seedBooksOpen(PAY);
  });
  test('m6 the payroll box: wrong, half-typed, then right, by keyboard; the prepared month in words', async ({ page, baseURL, browserName }) => {
    await as(page, baseURL!, maker); await ready(page, '/hr/payroll'); await expect(page.getByRole('table', { name: 'Payroll months' })).toBeVisible();
    const box = page.getByLabel('Month', { exact: true }), go = page.getByRole('button', { name: 'Prepare the month' }); await expect(go).toBeDisabled();
    if (browserName === 'chromium') { await box.focus(); await page.keyboard.type('Oct'); N('payroll, month part only', [await box.inputValue(), await go.isDisabled()]); await expect(go).toBeDisabled(); await box.fill(''); }
    else for (const wrong of ['2026-1', '2026-13', 'abc']) { await box.fill(wrong); await go.click(); await expect(page.locator('main [role="alert"]')).not.toBeEmpty(); N(`payroll "${wrong}"`, await page.locator('main [role="alert"]').innerText()); }
    await box.fill(PAY); await box.focus(); await page.keyboard.press('Enter');
    await expect(page.getByRole('table', { name: `Payslips for ${words(PAY)}` })).toContainText(worker.name); await look(page, 'payroll, prepared');
    await expect(page.locator(`dl[aria-label="Statutory summary for ${words(PAY)}"]`)).toBeVisible();
    await expect(page.getByRole('button', { name: `Open ${words(PAY)}`, exact: true })).toBeVisible();
  });
  test('m7 the month waiting for approval in words, on Pay approvals and Approvals; approved', async ({ page, baseURL }) => {
    await as(page, baseURL!, owner); await ready(page, '/approvals'); await expect(main(page)).toContainText(words(PAY)); await look(page, 'Approvals with a payroll month');
    await ready(page, '/hr/pay-approvals'); await page.getByRole('table', { name: 'Payroll months waiting' }).getByRole('button', { name: new RegExp(`by Month Maker ${u}`) }).click();
    const facts = page.locator('dl[aria-label="The change"]'); await expect(facts).toContainText(words(PAY)); await look(page, 'pay approval');
    await page.getByRole('button', { name: 'Approve', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click(); await expect(page.getByText('Approved.', { exact: true })).toBeVisible();
  });
  test('m8 payments and dues, their dialogs and the reopen, bank list and email panels in words', async ({ page, baseURL }) => {
    await as(page, baseURL!, payer); await ready(page, '/hr/payroll-payments');
    const pay = page.getByRole('button', { name: `Pay what’s left for ${words(PAY)}`, exact: true }); await expect(pay).toBeVisible(); await expect(page.getByRole('table', { name: 'Owed by scheme and month' })).toContainText(words(PAY)); await look(page, 'payroll payments');
    await pay.click(); const d = page.getByRole('dialog', { name: new RegExp(words(PAY)) }); await expect(d).toBeVisible(); await look(page, 'pay dialog', d); await page.keyboard.press('Escape'); await expect(d).toBeHidden(); await expect(pay).toBeFocused();
    const over = page.getByRole('button', { name: `Pay over PF for ${words(PAY)}`, exact: true }); await over.click(); const o = page.getByRole('dialog', { name: `Pay over PF for ${words(PAY)}`, exact: true }); await expect(o).toBeVisible(); await look(page, 'pay over dialog', o);
    await o.getByLabel('Pay from').selectOption({ label: 'Bank' }); await o.getByLabel('Challan number').fill(`VM${u}`); await o.getByRole('button', { name: 'Pay over' }).click(); await expect(o).toBeHidden();
    await expect(page.getByRole('table', { name: 'Payments made' })).toContainText(`PF, ${words(PAY)}`); await look(page, 'payments made');
    await as(page, baseURL!, owner); await ready(page, '/hr/payroll');
    await page.getByRole('button', { name: `Bank list for ${words(SLIP)}`, exact: true }).click(); await expect(page.getByRole('heading', { name: `Bank list for ${words(SLIP)}` })).toBeVisible(); await expect(page.getByRole('button', { name: 'Download the list' })).toBeVisible(); await look(page, 'bank list');
    const file = page.waitForEvent('download'); await page.getByRole('button', { name: 'Download the list' }).click(); expect((await file).suggestedFilename(), 'the file keeps its sortable name').toBe(`bank-list-${SLIP}.csv`);
    await page.getByRole('button', { name: `Payslip emails for ${words(SLIP)}`, exact: true }).click(); await expect(page.getByRole('heading', { name: `Payslip emails for ${words(SLIP)}` })).toBeVisible(); await look(page, 'payslip emails');
    const re = page.getByRole('button', { name: `Reopen ${words(PAY)}`, exact: true }); await expect(re).toBeVisible();
  });
  test('m9 my payslips and the public payslip link in words', async ({ page, baseURL, browser }) => {
    await as(page, baseURL!, slipper); await ready(page, '/tasks/my-work'); const link = page.getByRole('button', { name: `Make a new link to the ${words(SLIP)} payslip`, exact: true }); await expect(link).toBeVisible(); await look(page, 'my work');
    await expect(page.getByText(words(SLIP), { exact: true }).first()).toBeVisible(); await link.click(); const address = await page.getByLabel('Link', { exact: true }).inputValue();
    const c = await browser.newContext(); const open = await c.newPage(); await open.goto(address); await expect(open.getByRole('heading', { name: `Payslip for ${words(SLIP)}`, exact: true })).toBeVisible(); await look(open, 'public payslip'); await c.close();
    // Printouts keep what they said: only that it still comes out.
    const pdf = await page.request.get(`/api/payroll/payslips/${slipId}/pdf?input=${encodeURIComponent('{"paper":"a4"}')}`); expect(pdf.status()).toBe(200);
  });
  test('m10 attendance: the box, a person’s month in words, and the way there', async ({ page, baseURL, browserName }) => {
    await as(page, baseURL!, maker); await ready(page, '/hr/attendance'); const box = page.getByLabel('Month', { exact: true }); await expect(box).toHaveValue(today.slice(0, 7));
    if (browserName === 'chromium') { await box.focus(); await page.keyboard.press('Backspace'); N('attendance, half a month', [await box.inputValue(), (await main(page).innerText()).slice(0, 400)]); }
    else for (const wrong of ['2026-1', 'abc']) { await box.fill(wrong); N(`attendance "${wrong}"`, (await main(page).innerText()).slice(0, 400)); }
    await expect(page.getByRole('heading', { level: 1, name: 'Attendance' })).toBeVisible(); await box.fill(PAY);
    await page.getByRole('link', { name: new RegExp(worker.name) }).click(); await expect(page.getByRole('heading', { level: 1 })).toHaveText(`${worker.name} · ${words(PAY)}`); await look(page, 'a person’s month');
  });
  for (const bad of ['abc', '2026-13', '2026-1', '2026', '2026-00', '2026-10-05', '']) test(`m11 a person’s attendance with "${bad}" for a month in the address still opens`, async ({ page, baseURL }) => {
    await as(page, baseURL!, maker); await page.goto(`/hr/attendance/${workerId}?month=${encodeURIComponent(bad)}`);
    await expect(page.locator('main')).toBeVisible(); await page.waitForTimeout(1500); N(`address "${bad}"`, (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(-300));
    await expect(page.getByRole('heading', { level: 1 })).toContainText(worker.name); await expect(page.getByRole('heading', { level: 1 })).not.toContainText(/Invalid|January 2026/);
  });
});
