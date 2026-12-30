// Test round only, never merged (RAD-277, #842): line items as a table. Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, focused, main } from './o3.ts';
import { BUYER, item, seed, u } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
const say = (what: string, v: unknown) => console.log(`O842 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const shot = async (p: Page, name: string) => { if (test.info().project.name !== 'webkit') await p.screenshot({ path: `e2e/shots/842-${test.info().project.name}-${name}.png`, fullPage: true }); };
const line = (p: Page, n: number) => main(p).getByRole('group', { name: `Line ${n}`, exact: true });
async function pick(p: Page, scope: ReturnType<typeof line>, name: string, text: string) {
  const b = scope.getByRole('combobox', { name }); await b.click(); await b.fill(text); await p.getByRole('option').filter({ hasText: text }).first().click();
}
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
const FORMS = {
  quote: { url: '/sales/quotes/new', who: 'Customer', save: 'Save the quote', party: () => BUYER, disc: true, done: /\/sales\/quotes\/[0-9a-f-]{36}$/ },
  order: { url: '/sales/orders/new', who: 'Customer', save: 'Save the order', party: () => BUYER, disc: true, done: /\/sales\/orders\/[0-9a-f-]{36}$/ },
  po: { url: '/purchases/orders/new', who: 'Supplier', save: 'Save the draft', party: () => `OB supplier ${u}`, disc: false, done: /\/purchases\/orders\/[0-9a-f-]{36}$/ },
};
for (const [name, f] of Object.entries(FORMS)) test(`842 ${name}`, async ({ page }) => {
  test.setTimeout(180_000); const found: string[] = [], m = main(page); const total = m.locator('.record-total');
  await page.goto(f.url); await pick(page, m as never, f.who, f.party());
  await expect(btn(page, 'Remove line 1')).toHaveCount(0); // the only line can't go
  // Refused with an empty line: at its own box, and the cursor goes there.
  await btn(page, f.save).click(); await expect(m.getByText('Choose an item')).toBeVisible(); await page.waitForTimeout(300);
  say(`${name}: cursor after an empty save`, await focused(page)); await look(page, `${name}-empty-refused`, found);
  const fill = async (n: number, what: 'plain' | 'credit' | 'moved', qty: string, rate: string, d: string) => {
    await pick(page, line(page, n), 'Item', item(what).name); await line(page, n).getByLabel('Quantity', { exact: true }).fill(qty); await line(page, n).getByLabel('Rate', { exact: true }).fill(rate);
    if (f.disc) await line(page, n).getByLabel('Discount %', { exact: true }).fill(d);
  };
  await fill(1, 'plain', '3', '333.33', '7.5'); await btn(page, 'Add a line').click(); say(`${name}: cursor after Add a line`, await focused(page));
  await fill(2, 'credit', '1', '1234567.89', '0'); await btn(page, 'Add a line').click(); await fill(3, 'moved', '7', '0.35', '12.5');
  // Rounded per line: 3 x 333.33 less 7.5% = 924.99 (924.990750), 7 x 0.35 less 12.5% = 2.14 (2.143750).
  const want = f.disc ? ['₹924.99', '₹12,34,567.89', '₹2.14', '₹12,35,495.02'] : ['₹999.99', '₹12,34,567.89', '₹2.45', '₹12,35,570.33'];
  for (const n of [1, 2, 3]) await expect(line(page, n)).toContainText(want[n - 1]!);
  await expect(total).toContainText(want[3]!);
  await btn(page, 'Add a section').click(); await m.getByLabel('Section heading').fill('E2E parts'); await btn(page, 'Add a note').click(); await m.getByLabel('Note', { exact: true }).fill('E2E: a note long enough that it has to go over on to a second line of the box on a narrow phone');
  await look(page, `${name}-filled`, found);
  // By keyboard: from the item, through the boxes, to the cross.
  await line(page, 1).getByRole('combobox').focus(); const tabs: string[] = []; for (let i = 0; i < (f.disc ? 5 : 4); i += 1) { await page.keyboard.press('Tab'); tabs.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? (document.activeElement as HTMLInputElement)?.labels?.[0]?.textContent ?? document.activeElement?.tagName ?? '')); }
  say(`${name}: Tab from the item`, tabs);
  await btn(page, 'Move section 1 up').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(250); say(`${name}: cursor after the section went up`, await focused(page));
  // A number that isn't one: its line shows no amount, and the total leaves it out.
  const rate = line(page, 2).getByLabel('Rate', { exact: true }); await rate.fill('1,234'); await expect(line(page, 2)).not.toContainText('₹');
  await btn(page, f.save).click(); await expect(rate).toHaveAttribute('aria-invalid', 'true'); await page.waitForTimeout(300); say(`${name}: cursor after a refused rate`, await focused(page)); await look(page, `${name}-refused`, found);
  await btn(page, 'Remove line 2').click(); await page.waitForTimeout(250); say(`${name}: cursor after Remove line 2`, await focused(page));
  await expect(line(page, 3)).toHaveCount(0); await expect(line(page, 2)).toContainText(want[2]!);
  const left = f.disc ? '₹927.13' : '₹1,002.44'; await expect(total).toContainText(left);
  await btn(page, f.save).click(); await expect(page).toHaveURL((x) => f.done.test(x.pathname), { timeout: 20_000 }); await expect(m).toContainText(left.replace('₹', '')); await expect(m).toContainText('E2E parts');
  await page.goto(`${new URL(page.url()).pathname}/edit`); await expect(line(page, 2)).toContainText(want[2]!, { timeout: 15_000 }); await expect(line(page, 1).getByRole('combobox')).toHaveValue(new RegExp(item('plain').name)); await expect(total).toContainText(left); await look(page, `${name}-edit`, found);
  say(`${name}: LAYOUT`, found); expect(found).toEqual([]);
});
