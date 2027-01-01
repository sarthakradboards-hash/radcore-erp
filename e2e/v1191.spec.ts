// Test round only, never merged (radcore-erp#1191): how the reports and dashboards are laid out. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, showTheme, test } from './fixtures.ts';
import { call, enc, main, seedSales, today } from './o3.ts';
import { stateFor } from './people.ts';
import { seedMonthSales, type MonthSale } from './seed-month.ts';

test.use({ actionTimeout: 15_000, storageState: stateFor('owner') });
test.describe.configure({ timeout: 420_000 });
const say = (what: string, v: unknown) => console.log(`O1191 ${what} => ${JSON.stringify(v)}`);
const month = today.slice(0, 7), from = `${Number(month.slice(5)) < 4 ? Number(month.slice(0, 4)) - 1 : month.slice(0, 4)}-04-01`;
let sales: [MonthSale, MonthSale], seed: Awaited<ReturnType<typeof seedSales>>;
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  seed = await seedSales(browser, baseURL!);
  sales = await seedMonthSales(today, ['20000', '10000'], randomUUID().slice(0, 5).toUpperCase());
});

const open = async (page: Page, path: string) => {
  await page.goto(path);
  await page.locator('h1').first().waitFor();
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.kit-skeleton-row:visible')).toHaveCount(0);
};
/** Each table as drawn, and anything wrong with how it fits. */
const tables = (page: Page) => page.evaluate(() => {
  const wrong: string[] = [], doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth) wrong.push(`page swipes ${doc.scrollWidth - doc.clientWidth}px`);
  const drawn = [...document.querySelectorAll<HTMLElement>('#main .kit-table')].map((t) => {
    const name = (t.querySelector('caption')?.textContent ?? '').trim(), scroll = t.querySelector('.kit-table-scroll')!;
    if (scroll.scrollWidth > scroll.clientWidth) wrong.push(`${name}: swipes ${scroll.scrollWidth - scroll.clientWidth}px`);
    for (const c of t.querySelectorAll<HTMLElement>('tbody :is(th, td), tfoot :is(th, td)')) {
      const b = c.getBoundingClientRect();
      if (b.width === 0) continue;
      if (b.right > doc.clientWidth + 1 || b.left < 0 || c.scrollWidth > c.clientWidth + 1) wrong.push(`${name}: a value sticks out: ${c.textContent}`);
    }
    const r = t.getBoundingClientRect();
    return { name, cards: getComputedStyle(t.querySelector('tbody tr')!).display !== 'table-row', rows: t.querySelectorAll('tbody tr').length, top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width) };
  });
  return { wrong: [...new Set(wrong)], drawn };
});
/** A row's visible parts, each with the column name drawn before it. */
const parts = (page: Page, row: string) => page.locator(row).first().evaluate((tr) => [...(tr as HTMLTableRowElement).cells].filter((c) => c.getClientRects().length > 0)
  .map((c) => `${getComputedStyle(c, '::before').content.split(' / ')[0]!.replace(/^none$/, '')}|${c.textContent}`));

const REPORTS = ['trial-balance', 'profit-and-loss', 'balance-sheet', 'hsn-summary', 'stock-valuation', 'day-book', 'profit', 'ageing'].map((n) => `/accounts/reports/${n}`)
  .concat(`/accounts/gst/gstr1?month=${month}`, `/accounts/gst/gstr3b?month=${month}`);

test('1191-1 profit and loss: the total line, the gap, light and dark', async ({ page }) => {
  for (const width of [1366, 1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await open(page, '/accounts/reports/profit-and-loss');
    for (const theme of ['light', 'dark'] as const) {
      await showTheme(page, theme);
      const look = await page.locator('#main .kit-table').evaluateAll((all) => all.map((t) => {
        const row = t.querySelector('tfoot tr')!, box = t.querySelector('table')!.getBoundingClientRect(), r = row.getBoundingClientRect();
        return { caption: t.querySelector('caption')!.textContent, rows: t.querySelectorAll('tbody tr').length, table: [box.left, box.right], row: [r.left, r.right], rowLine: getComputedStyle(row).borderTopWidth,
          cells: [...row.children].map((c) => { const s = getComputedStyle(c), b = c.getBoundingClientRect();
            return { text: c.textContent, line: s.borderTopWidth, style: s.borderTopStyle, colour: s.borderTopColor, weight: s.fontWeight, left: b.left, right: b.right, top: b.top }; }) };
      }));
      say(`pl ${width} ${theme}`, look);
      expect.soft(look).toHaveLength(2);
      expect.soft(look[0]!.rows).toBeGreaterThan(0);
      for (const t of look) {
        for (const c of t.cells) expect.soft(c.weight, `${width}: ${c.text} is bold`).toBe('700');
        if (width > 1000) {
          for (const c of t.cells) expect.soft([c.line, c.style], `${width}: the line over ${c.text}`).toEqual(['2px', 'solid']);
          expect.soft(Math.abs(t.cells[0]!.left - t.table[0]!), 'the line starts at the table\'s left').toBeLessThanOrEqual(1);
          expect.soft(Math.abs(t.cells[0]!.right - t.cells[1]!.left), 'no break in the line').toBeLessThanOrEqual(1);
          expect.soft(Math.abs(t.cells[1]!.right - t.table[1]!), 'the line ends at the table\'s right').toBeLessThanOrEqual(1);
          expect.soft(t.cells[0]!.top).toBe(t.cells[1]!.top);
          expect.soft(t.cells[0]!.colour).toBe(t.cells[1]!.colour);
        } else { expect.soft(t.rowLine).toBe('2px'); expect.soft(Math.abs(t.row[1]! - t.table[1]!)).toBeLessThanOrEqual(1); }
      }
      await expectAccessible(page);
    }
    const d = await tables(page);
    say(`pl ${width} fit`, d);
    expect.soft(d.wrong).toEqual([]);
    expect.soft(d.drawn[1]!.top - d.drawn[0]!.bottom, `${width}: Income and Expenses stand apart`).toBeGreaterThanOrEqual(12);
    expect.soft(d.drawn.every((t) => t.cards === width < 1000)).toBe(true);
  }
});

for (const width of [390, 320]) {
  test(`1191-2 every report on a ${width} px phone, with rows`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const api = page.request;
    const pl = await call<{ income: { accountId: string }[] }>(api, 'get', `/reports/profit-and-loss?input=${enc({ from, to: today })}`);
    for (const path of [...REPORTS, `/accounts/reports/ledger?accountId=${pl.income[0]!.accountId}&from=${from}&to=${today}`, `/accounts/reports/party-ledger?partyId=${sales[0].partyId}&from=${from}&to=${today}`]) {
      await open(page, path);
      const d = await tables(page);
      say(`${width} ${path.split('?')[0]}`, { wrong: d.wrong, drawn: d.drawn.map((t) => `${t.name}: ${t.rows} rows, ${t.cards ? 'cards' : 'TABLE'}`) });
      say(`${width} ${path.split('?')[0]} first card`, await parts(page, '#main .kit-table tbody tr'));
      expect.soft(d.wrong, path).toEqual([]);
      expect.soft(d.drawn.length, `${path} shows a table`).toBeGreaterThan(0);
      expect.soft(d.drawn.every((t) => t.cards), `${path} is cards`).toBe(true);
      for (let i = 1; i < d.drawn.length; i++) expect.soft(d.drawn[i]!.top - d.drawn[i - 1]!.bottom, `${path}: a gap above ${d.drawn[i]!.name}`).toBeGreaterThanOrEqual(12);
      for (const theme of ['light', 'dark'] as const) { await showTheme(page, theme); await expectAccessible(page); }
      await showTheme(page, 'light');
    }
  });
}

test('1191-3 GSTR-1: a registered buyer\'s card, and a long invoice of two rates', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await open(page, `/accounts/gst/gstr1?month=${month}`);
  const b2b = page.getByRole('region', { name: 'Table 4A: B2B invoices' });
  const row = b2b.locator('tbody tr').filter({ hasText: sales[0].number });
  await expect(row).toContainText(sales[0].gstin!);
  say('b2b card', await row.evaluate((tr) => [...(tr as HTMLTableRowElement).cells].map((c) => `${getComputedStyle(c, '::before').content}|${c.textContent}`)));
  await expect(b2b.getByRole('row').filter({ hasText: sales[0].number })).toHaveCount(1);
  let long = false;
  const second = async (width: number) => {
    const next = b2b.locator('tbody tr').filter({ hasText: sales[0].number }).first().locator('xpath=following-sibling::tr[1]');
    const carded = await b2b.locator('tbody tr').first().evaluate((tr) => getComputedStyle(tr).display !== 'table-row');
    const shown = await next.getByText(sales[0].number).isVisible();
    say(`second rate ${width} long=${long}`, { carded, shown, parts: await next.evaluate((tr) => [...(tr as HTMLTableRowElement).cells].filter((c) => c.getClientRects().length > 0).map((c) => `${getComputedStyle(c, '::before').content}|${c.innerText}`)) });
    await expect.soft(next, 'the row after it is its second rate').toContainText('5%');
    expect.soft(shown, `${width}: the second rate says its number on a card only`).toBe(carded);
  };
  // The same return with that invoice at two rates, then with long figures too.
  await page.route('**/gst/returns/gstr1?**', async (route) => {
    const res = await route.fetch(), body = JSON.parse(!long ? await res.text() : (await res.text()).replaceAll(/"(-?)\d+\.\d{2}"/g, '"$112345678.90"')) as { table4a: { number: string; items: unknown[] }[] };
    for (const d of body.table4a) if (d.number === sales[0].number) d.items.push({ ...(d.items[0] as object), rate: '5' });
    await route.fulfill({ response: res, json: body });
  });
  for (const [width, big] of [[320, false], [1366, false], [1920, false], [320, true], [390, true], [1280, true], [1366, true]] as const) {
    long = big;
    await page.setViewportSize({ width, height: 800 });
    await open(page, `/accounts/gst/gstr1?month=${month}`);
    const d = await tables(page);
    say(`gstr1 long ${width}`, { wrong: d.wrong, drawn: d.drawn.map((t) => `${t.name}: ${t.rows} rows, ${t.cards ? 'cards' : 'table'}, ${t.width}px`) });
    expect.soft(d.wrong, `long figures at ${width}`).toEqual([]);
    await second(width);
  }
});

test('1191-4 dashboards take the whole width', async ({ page }) => {
  for (const width of [1920, 1366, 1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const path of ['/dashboard/sales', '/dashboard/accounts', '/dashboard/stores', '/dashboard/hr', '/dashboard', '/workshop/dashboard']) {
      await open(page, path);
      const look = await page.evaluate(() => {
        const doc = document.documentElement, m = document.querySelector<HTMLElement>('#main .dash')?.getBoundingClientRect();
        return { swipes: doc.scrollWidth - doc.clientWidth, dash: m && [Math.round(m.left), Math.round(m.right)], grids: [...document.querySelectorAll('.dash-kpis, .dash-charts')].map((g) => {
          const all = [...g.children].map((c) => c.getBoundingClientRect()), top = Math.min(...all.map((c) => c.top));
          return { grid: g.className, box: [Math.round(g.getBoundingClientRect().left), Math.round(g.getBoundingClientRect().right)], firstRowEnds: Math.round(Math.max(...all.filter((c) => Math.abs(c.top - top) < 2).map((c) => c.right))), widths: all.map((c) => Math.round(c.width)), rows: new Set(all.map((c) => Math.round(c.top))).size };
        }) };
      });
      say(`${path} ${width}`, look);
      // A chart's card, with its drawing, is no taller than most of a laptop's screen.
      const charts = await page.locator('.dash-chart').evaluateAll((all) => all.map((c) => { const b = c.getBoundingClientRect(), d = c.querySelector('svg')?.getBoundingClientRect();
        return { title: (c.querySelector('.dash-chart-title')?.textContent ?? '').trim(), card: [Math.round(b.width), Math.round(b.height)], drawing: d && [Math.round(d.width), Math.round(d.height)] }; }));
      say(`charts ${path} ${width}`, charts);
      if (!['/dashboard/hr', '/workshop/dashboard'].includes(path)) expect.soft(charts.length, `${path} shows a chart`).toBeGreaterThan(0);
      for (const c of charts) expect.soft(c.card[1], `${path} ${width}: height of ${c.title}`).toBeLessThanOrEqual(640);
      expect.soft(look.swipes, `${path} ${width}`).toBeLessThanOrEqual(0);
      for (const g of look.grids) expect.soft(Math.abs(g.firstRowEnds - g.box[1]!), `${path} ${width} ${g.grid}: the first row reaches the right edge`).toBeLessThanOrEqual(1);
      const bars = await page.locator('.dash-bars').evaluateAll((all) => all.map((svg) => { const b = svg.getBoundingClientRect(), ends = [...svg.querySelectorAll('rect')].map((x) => x.getBoundingClientRect());
        return { width: Math.round(b.width), longest: ends.length === 0 ? 0 : Math.round(Math.max(...ends.map((x) => x.right)) - b.left), cut: ends.some((x) => x.right > b.right + 1 || x.bottom > b.bottom + 1) }; }));
      say(`bars ${path} ${width}`, bars);
      for (const b of bars) { expect.soft(b.cut, `${path} ${width}: a bar is cut off`).toBe(false); if (path !== '/workshop/dashboard') expect.soft(b.longest, `${path} ${width}: bars are drawn`).toBeGreaterThan(0); }
      if (path === '/dashboard/sales') {
        expect.soft(look.grids).toHaveLength(2);
        await expect(main(page)).toContainText('₹');
      }
      if (path === '/dashboard/sales' || width === 1366) {
        for (const theme of ['light', 'dark'] as const) { await showTheme(page, theme); await expectAccessible(page); }
        await showTheme(page, 'light');
      }
    }
  }
  say('seeded', seed.u);
});

test('1191-5 the day book: each line on a phone says its entry, a table says it once', async ({ page }) => {
  for (const width of [320, 390, 1280, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    await open(page, '/accounts/reports/day-book');
    const rows = await page.locator('#main .kit-table tbody tr').evaluateAll((all) => all.map((tr) => {
      const a = tr.querySelector<HTMLAnchorElement>('a[href*="journal"]'), cell = a?.closest('td');
      return { all: a?.textContent ?? '', href: a?.getAttribute('href'), shown: a !== null && a.getClientRects().length > 0, name: cell ? getComputedStyle(cell, '::before').content : '', text: (tr as HTMLElement).innerText.replace(/\s+/g, ' ') };
    }));
    say(`day book ${width}`, { rows: rows.length, shown: rows.filter((x) => x.shown).length, entries: new Set(rows.map((x) => x.all)).size, first: rows.slice(0, 4) });
    expect.soft(new Set(rows.map((x) => x.all)).size, 'entries have several lines').toBeLessThan(rows.length);
    if (width < 1000) for (const x of rows) expect.soft(x.shown, `${width}: ${x.text}`).toBe(true);
    else expect.soft(rows.filter((x) => x.shown).length).toBe(new Set(rows.map((x) => x.all)).size);
    expect.soft((await tables(page)).wrong).toEqual([]);
    for (const theme of ['light', 'dark'] as const) { await showTheme(page, theme); await expectAccessible(page); }
  }
  // The repeated number is a working link on a card.
  await page.setViewportSize({ width: 320, height: 800 });
  await open(page, '/accounts/reports/day-book');
  const link = page.locator('#main .kit-table tbody tr').nth(1).getByRole('link').first(), number = (await link.textContent())!;
  await link.click();
  await expect(page.locator('h1').first()).toContainText(number);
});
