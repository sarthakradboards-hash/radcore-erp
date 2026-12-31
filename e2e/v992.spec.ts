// Test round only, never merged (RAD-277, #992): a document's cards, rates and totals, real and with made-up answers.
import { createRequire } from 'node:module';
import type { Page } from '@playwright/test';
import { contractFor, fake, loadContracts } from './fakes924.ts';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { call, enc, main, seedSales, theme } from './o3.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('owner'), actionTimeout: 20_000 });
// WebKit's own screenshots put a stylesheet line in the console: taken out again after each.
let said: string[] = []; test.beforeEach(({ pageProblems }) => { said = pageProblems; });
const shot = async (p: Page, how: Parameters<Page['screenshot']>[0]) => { const had = said.length; await p.screenshot(how); await p.waitForTimeout(150); const mine = said.splice(had).filter((x) => !/inline/.test(x) || !/style-src|stylesheet/.test(x)); said.push(...mine); };
const N = (what: string, v: unknown) => console.log(`V992 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const ID = 'e2e0e2e0-0000-4000-8000-000000000992', contracts = await loadContracts();
const WIDTHS = [320, 390, 760, 800, 1024, 1366];
/** What a person would see wrong in the lines and the totals of the document on screen. */
const look = async (page: Page, name: string, found: string[], widths = WIDTHS) => {
  for (const to of ['light', 'dark'] as const) { await theme(page, to); for (const width of widths) {
    await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(200);
    const m = await page.evaluate(() => {
      const out: string[] = [], said: Record<string, unknown> = {}, root = document.documentElement, seen = (e: Element) => e.checkVisibility() && !e.closest('.visually-hidden');
      if (root.scrollWidth > root.clientWidth) { out.push(`sideways ${root.scrollWidth - root.clientWidth}`); said['wide'] = [...document.querySelectorAll('main *')].filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > root.clientWidth + 1).slice(0, 4).map((e) => `${e.tagName}.${e.className} ${(e.textContent ?? '').slice(0, 30)}`); }
      for (const dl of document.querySelectorAll<HTMLElement>('.record-totals')) {
        const dts = [...dl.querySelectorAll('dt')], dds = [...dl.querySelectorAll('dd')], text = (e: Element) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); };
        const rights = dds.map((d) => Math.round(text(d).right)); if (Math.max(...rights) - Math.min(...rights) > 2) out.push(`figures not under one another: ${rights.join(',')}`);
        for (const [i, dt] of dts.entries()) { const a = text(dt), b = text(dds[i]!); if (Math.abs(dt.getBoundingClientRect().top - dds[i]!.getBoundingClientRect().top) > 2) out.push(`${dt.textContent} not beside its figure`); if (b.left - a.right < 8) out.push(`${dt.textContent} touches its figure`); if (b.height > a.height * 1.6) out.push(`${dt.textContent}: the figure is on two lines`); }
        const last = dts.at(-1)!; if (!/total/i.test(last.textContent ?? '') || Number(getComputedStyle(last).fontWeight) < 600 || parseFloat(getComputedStyle(last).borderTopWidth) < 1) out.push(`the last total is not set apart: ${last.textContent}`);
        const table = [...document.querySelectorAll<HTMLElement>('.kit-table')].filter((t) => t.checkVisibility() && t.getBoundingClientRect().bottom <= dl.getBoundingClientRect().top + 2).at(-1)?.getBoundingClientRect();
        if (table !== undefined) { const gap = dl.getBoundingClientRect().top - table.bottom; if (gap < 8) out.push(`totals ${Math.round(gap)}px under the lines`); said['off'] = Math.round(table.right - Math.max(...rights)); if (root.clientWidth >= 768 && Math.abs(table.right - Math.max(...rights)) > 32) out.push(`figures ${Math.round(table.right - Math.max(...rights))}px from the lines' right edge`); }
        said['totals'] = dts.map((d, i) => `${d.textContent} ${dds[i]!.textContent}`);
      }
      for (const box of document.querySelectorAll<HTMLElement>('main .kit-table')) { if (!box.checkVisibility()) continue; const carded = box.matches('.kit-table-carded'), scroll = box.querySelector<HTMLElement>('.kit-table-scroll')!;
        if (carded && scroll.scrollWidth > scroll.clientWidth + 1) out.push(`cards swipe ${scroll.scrollWidth - scroll.clientWidth}`); (said['tables'] ??= [] as string[]) && (said['tables'] as string[]).push(`${(box.querySelector('caption')?.textContent ?? '').slice(0, 30)}: ${carded ? 'cards' : 'table'}${box.querySelector('caption.visually-hidden') ? ', caption hidden' : ''}`);
        for (const td of box.querySelectorAll<HTMLElement>('tbody :is(td, th)')) { const label = td.dataset['label'] ?? '', value = (td.textContent ?? '').trim();
          if (/^(Rate|PO rate)$/i.test(label) && value !== '' && !/^₹[\d,]+\.\d{2,6}$|•/.test(value)) out.push(`rate said as ${value}`);
          if (carded && td.querySelector(':scope > .record-section, :scope > .record-note') && !['none', 'normal'].includes(getComputedStyle(td, '::before').content)) out.push(`a section named ${getComputedStyle(td, '::before').content}`);
          if (carded && seen(td)) { const r = td.closest('tr')!.getBoundingClientRect(), b = td.getBoundingClientRect(); if (b.right > r.right + 1 || b.left < r.left - 1 || td.scrollWidth > td.clientWidth + 1) out.push(`${label} past its card`); }
          if (!seen(td) && value !== '' && !td.closest('[hidden]') && !(td.dataset['zero'] !== undefined && box.clientWidth < 640)) out.push(`${label} ${value} not shown`); } }
      return { out: [...new Set(out)], said };
    });
    if (to === 'light') N(`${name} ${width}`, m.said); found.push(...m.out.map((x) => `${name} ${width}: ${x}`)); await shot(page, { path: test.info().outputPath(`${name}-${width}-${to}.png`), fullPage: true });
    if ([320, 800, 1366].includes(width)) found.push(...(await seriousA11yIssues(page)).map((x) => `${name} ${width} ${to}: ${String(x).slice(0, 200)}`));
  } }
};

test('992-1 a real invoice, its order and a quote, and the customer’s copy', async ({ page, browser, baseURL }) => {
  test.setTimeout(400_000); const s = await seedSales(browser, baseURL!), found: string[] = [], r = page.request;
  const { items: [order] } = await call<{ items: { id: string }[] }>(r, 'get', `/sales/orders?input=${enc({ filter: { partyId: s.dealerId }, limit: 50 })}`), { items: [quote] } = await call<{ items: { id: string }[] }>(r, 'get', `/sales/quotes?input=${enc({ filter: { partyId: s.otherId }, limit: 50 })}`);
  for (const [name, path] of [['invoice', `/sales/invoices/${s.open.id}`], ['order', `/sales/orders/${order!.id}`], ['quote', `/sales/quotes/${quote!.id}`]] as const) {
    await page.goto(path); await expect(main(page).locator('.record-totals')).toBeVisible(); await look(page, name, found);
    // The lines keep their name for a screen reader although the caption is hidden; a zero IGST leaves the phone's card only.
    await expect(main(page).getByRole('table', { name: /^Lines/ })).toBeVisible(); const igst = main(page).locator('.kit-table-stack tbody [data-label="IGST"]').first();
    await page.setViewportSize({ width: 390, height: 800 }); await expect(igst).toBeHidden(); await expect(main(page).locator('.kit-table-stack tbody [data-label="CGST"]').first()).toBeVisible(); await page.setViewportSize({ width: 1920, height: 900 }); await expect(igst).toBeVisible();
  }
  const { path } = await call<{ path: string }>(r, 'post', `/sales/invoices/${s.open.id}/links`, { id: s.open.id }); await page.goto(path); await expect(page.getByRole('heading', { level: 1 })).toContainText(s.open.number); await look(page, 'copy', found, [320, 390, 800, 1366]);
  expect([...new Set(found)]).toEqual([]);
});

test('992-2 long names and lakhs, on each kind of document', async ({ page }) => {
  test.setTimeout(500_000); const found: string[] = [];
  await page.route(/\/api\//, async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '');
    if (route.request().method() !== 'GET' || /^\/(me|admin\/permissions|number-series|settings|notifications.*)$|\/pdf$/.test(path)) return route.fallback();
    const c = contractFor(contracts, path); if (c === undefined) return route.fallback(); const body = fake(c.output) as Record<string, unknown>; if ('id' in body && path.includes(ID)) body['id'] = ID; const past = ({ invoices: 'posted', 'credit-notes': 'posted', bills: 'posted' } as Record<string, string>)[path.split('/')[2] ?? '']; if (past !== undefined && 'status' in body && path.endsWith(ID)) body['status'] = past;
    // Two couriers on one order is #989's fault, tested there.
    if (path === '/sales/deliveries') (body['items'] as Record<string, unknown>[]).forEach((d) => { d['courier'] = null; }); return route.fulfill({ json: body });
  });
  for (const path of ['/sales/quotes', '/sales/orders', '/sales/invoices', '/sales/credit-notes', '/purchases/orders', '/purchases/bills']) { await page.setViewportSize({ width: 1366, height: 800 }); await page.goto(`${path}/${ID}`); await expect(main(page).locator('.kit-table').first()).toBeVisible({ timeout: 25_000 }); const has = await main(page).locator('.record-totals').count(); N(`${path} totals`, has); if (has === 0 && path.startsWith('/sales/')) found.push(`${path}: no totals`); await look(page, `fake${path.replaceAll('/', '-')}`, found); }
  const job = ((await import(createRequire(import.meta.url).resolve('@radcore/lib-service/contract').replace(/^([A-Z]:)/, 'file:///$1'))) as Record<string, { path: string; output: Parameters<typeof fake>[0] }>)['viewJobLink']!, receipts = fake(((await import(createRequire(import.meta.url).resolve('@radcore/lib-service/contract').replace(/^([A-Z]:)/, 'file:///$1'))) as Record<string, { output: Parameters<typeof fake>[0] }>)['viewJobReceipts']!.output);
  await page.route(new RegExp(`/api${job.path.replace(/:\w+/g, '[^/]+')}(\\?|$)`), (route) => route.fulfill({ json: { ...(fake(job.output) as Record<string, unknown>), status: 'approval' } })); await page.route(/\/api\/l\/job\/receipts(\?|$)/, (route) => route.fulfill({ json: receipts })); await page.goto('/l/job#token=made-up-token-for-a-test-round-0001'); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); N('job said', (await page.getByRole('main').innerText()).slice(0, 500)); await look(page, 'job', found, [320, 390, 800, 1366]);
  expect([...new Set(found)]).toEqual([]);
});
