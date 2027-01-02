// Test round only, never merged (RAD-278, #1342): every chart on every dashboard at phone widths, light and dark. Made-up data.
import { randomUUID } from 'node:crypto';
import { expect, expectAccessible, showTheme, test } from './fixtures.ts';
import { faults, main, open, seedSales } from './o3.ts';
import { apiSignIn, changePerson, seedEmployee, seedPaidMonth, seedPayrollReset, seedPerson } from './people.ts';
test.describe.configure({ timeout: 300_000 });
const say = (what: string, v: unknown) => console.log(`OCa ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const MONTHS = ['2033-01', '2033-02', '2033-03', '2033-04', '2033-05', '2033-06'];
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seedSales(browser, baseURL!); });
for (const path of ['/workshop/dashboard', '/dashboard']) test(`charts of ${path}`, async ({ page, baseURL }) => {
  const measure = () => page.locator('#main .dash-chart svg').evaluateAll((all) => all.filter((g) => g.querySelector('text') !== null).map((g) => {
    const box = g.getBoundingClientRect(), card = g.closest('figure')!.getBoundingClientRect(), svg = g as SVGSVGElement, k = svg.viewBox.baseVal !== null && svg.viewBox.baseVal.width > 0 ? box.width / svg.viewBox.baseVal.width : 1;
    const t = Array.from(g.querySelectorAll('text')).filter((x) => x.getClientRects().length > 0), r = t.map((x) => x.getBoundingClientRect()), size = t.map((x) => Math.round(parseFloat(getComputedStyle(x).fontSize) * k * 10) / 10), over: string[] = [];
    for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (Math.min(r[i]!.right, r[j]!.right) - Math.max(r[i]!.left, r[j]!.left) > 0 && Math.min(r[i]!.bottom, r[j]!.bottom) - Math.max(r[i]!.top, r[j]!.top) > 4) over.push(`${t[i]!.textContent} / ${t[j]!.textContent}`);
    const row = r.filter((x) => Math.abs(x.top - r[0]!.top) < 2), gaps = row.slice(1).map((x, j) => Math.round((x.left - row[j]!.right) * 10) / 10);
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!, lum = (c: string) => { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const [a, b, d] = Array.from(ctx.getImageData(0, 0, 1, 1).data).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * a! + 0.7152 * b! + 0.0722 * d!; };
    const ls = [lum(getComputedStyle(t[0]!).fill), lum(getComputedStyle(g.closest('figure')!).backgroundColor)].sort((a, b) => b - a);
    const months = svg.classList.contains('dash-svg'), feet = Math.max(0, ...Array.from(g.querySelectorAll('rect, circle')).map((b) => b.getBoundingClientRect().bottom)), top = months ? box.top + Number(t[0]!.getAttribute('y')) * k - size[0]! * 0.72 : 0;
    return { chart: g.closest('figure')!.querySelector('figcaption')?.textContent, names: t.map((x) => x.textContent), all: g.querySelectorAll('text').length, px: Math.min(...size), gaps, over, pastCard: r.filter((x) => x.left < card.left + 1 || x.right > card.right - 1 || x.bottom > card.bottom - 1).length, pastDrawing: t.filter((_, i) => r[i]!.left < box.left - 0.5 || r[i]!.right > box.right + 0.5).map((x, i) => `${x.textContent ?? ""} ${String(i)}`), months, pastScreen: r.filter((x) => x.left < 0 || x.right > document.documentElement.clientWidth).length, toBars: months ? Math.round((top - feet) * 10) / 10 : null, contrast: Math.round(((ls[0]! + 0.05) / (ls[1]! + 0.05)) * 10) / 10 };
  }));
  const pay = path === '/dashboard/hr'; try {
    if (pay) { const e = await seedEmployee(await seedPerson('stores', { name: `Chart person ${randomUUID().slice(0, 5)}` })); for (const [i, m] of MONTHS.entries()) await seedPaidMonth(m, [{ employeeId: e, net: `${1_234_567 + 300_000 * (i % 3)}.00`, account: false }]); }
    const owner = await apiSignIn(baseURL!, (await seedPerson('owner')).email); await changePerson(page, (await owner.storageState()).cookies);
    await page.setViewportSize({ width: 320, height: 800 }); await open(page, path); if (path === '/dashboard') await page.getByLabel('Period').selectOption({ index: 2 }); await page.waitForLoadState('networkidle');
    for (const theme of ['light', 'dark'] as const) { await showTheme(page, theme); for (const width of theme === 'light' ? [320, 360, 390, 480, 481, 768, 1280] : [320, 360, 390]) {
      await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(250); const all = await measure(); expect(all.length, 'charts with names').toBeGreaterThan(0);
      for (const c of all) { const at = `${path} ${width} ${theme}: ${c.chart}`; if (theme === 'light') say(at, c); if (width <= 390) expect.soft(c.px, `${at}: size`).toBeGreaterThanOrEqual(10.5); expect.soft(c.over, `${at}: names over each other`).toEqual([]); if (c.months && width <= 480) expect.soft(c.pastDrawing, `${at}: past the drawing`).toEqual([]); if (c.months) expect.soft(c.names.length, `${at}: names shown`).toBeGreaterThanOrEqual(Math.min(3, c.all)); if (width >= 1280) expect.soft(c.names.length, `${at}: all shown`).toBe(c.all); expect.soft(c.pastCard, `${at}: past the card`).toBe(0); expect.soft(c.pastScreen, `${at}: past the screen`).toBe(0); expect.soft(c.contrast, `${at}: contrast`).toBeGreaterThanOrEqual(4.5); if (c.toBars !== null) expect.soft(c.toBars, `${at}: names on the bars`).toBeGreaterThanOrEqual(-1); }
      const f = await faults(page); if (f.length > 0) say(`${path} ${width} ${theme} the page`, f); expect.soft(f.filter((x) => /sideways|past the screen|over each other|cut off/.test(x)), `${path} ${width} ${theme}`).toEqual([]);
    } await page.setViewportSize({ width: 360, height: 800 }); await expectAccessible(page); }
    if (path === '/dashboard/accounts') say('GST card', await main(page).getByText(/credit carried forward|marked filed/).allInnerTexts());
    const filed = main(page).getByRole('link', { name: 'Open filed returns' }); if (path === '/dashboard/accounts') { say('filed returns link', await filed.count()); if (await filed.count() > 0) { await filed.click(); await expect(page).toHaveURL(/\/accounts\/gst\/filings$/); say('lands on', await page.getByRole('heading', { level: 1 }).innerText()); } }
    void main; await owner.dispose();
  } finally { if (pay) for (const m of MONTHS) await seedPayrollReset(m); }
});

// The eight weeks as they come, then moved on so that they cross the year, with figures in each.
test('the weeks chart: short dates under their own bars, in full in the tooltip and the table', async ({ page, baseURL }) => {
  let move = 0; await page.route(/\/api\/jobs\/dashboard|\/api\/service\/dashboard|\/api\/workshop\/dashboard/, async (route) => { const r = await route.fetch(), body = (await r.json()) as { weeks?: { weekStart: string; received: number; handedBack: number }[] }; if (body.weeks === undefined) return route.fulfill({ response: r }); return route.fulfill({ response: r, json: { ...body, weeks: body.weeks.map((w, i) => ({ ...w, weekStart: new Date(Date.parse(`${w.weekStart}T00:00:00Z`) + move * 86_400_000).toISOString().slice(0, 10), received: i + 1, handedBack: 8 - i })) } }); });
  const owner = await apiSignIn(baseURL!, (await seedPerson('owner')).email); await changePerson(page, (await owner.storageState()).cookies);
  for (const days of [0, 28]) { move = days; await open(page, '/workshop/dashboard'); await page.waitForLoadState('networkidle'); const card = page.locator('#main figure').filter({ hasText: 'Received and handed back, by week' });
    for (const width of [320, 390, 768, 1280]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(250);
      const g = await card.locator('svg.dash-svg > g').evaluateAll((all) => all.map((x) => { const t = x.querySelector('text')!, shown = t.getClientRects().length > 0, r = Array.from(x.querySelectorAll('rect')).map((b) => b.getBoundingClientRect()), n = t.getBoundingClientRect(), left = Math.min(...r.map((b) => b.left)), right = Math.max(...r.map((b) => b.right)); return { full: x.querySelector('title')?.textContent ?? '', name: t.textContent ?? '', shown, off: shown ? Math.round(Math.abs((n.left + n.right) / 2 - (left + right) / 2) * 10) / 10 : 0 }; }));
      say(`weeks moved ${String(days)}, ${String(width)}`, g.filter((x) => x.shown)); expect(g.length).toBe(8); expect.soft(g.filter((x) => x.shown).length, `${String(days)} ${String(width)}: dates shown`).toBeGreaterThanOrEqual(width >= 1280 ? 8 : 3); for (const x of g) { expect.soft(x.off, `${x.name} under its bars at ${String(width)}`).toBeLessThan(3); expect.soft(x.full).toMatch(/^\d{2}-\d{2}-\d{4}$/); } }
    const table = await card.getByRole('rowheader').allInnerTexts(); say(`table, moved ${String(days)}`, table); expect.soft(table.every((x) => /^\d{2}-\d{2}-\d{4}$/.test(x))).toBe(true); } await owner.dispose();
});
