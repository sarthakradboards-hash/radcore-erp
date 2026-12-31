// Test round only, never merged (RAD-277, #1013): the hint in an empty box, its colour as the browser says and as it is painted.
import type { Locator, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, showTheme } from './o3.ts';
test.use({ actionTimeout: 15_000, deviceScaleFactor: 3, expectedStatuses: [400, 422] });
test.describe.configure({ timeout: 420_000 });
const who = () => test.info().project.name;
const PAGES = ['/purchases/receipts', '/purchases/bills', '/sales/credit-notes', '/admin/parties', '/admin/settings', '/sales/quotes/new', '/purchases/orders/new'];

/** The strongest contrast painted inside the box against its own ground. `lab` is a blank page: no CSP there. */
async function painted(page: Page, lab: Page, box: Locator) {
  await box.scrollIntoViewIfNeeded(); const r = (await box.boundingBox())!;
  const shot = await page.screenshot({ clip: { x: r.x + 5, y: r.y + 5, width: r.width - 10, height: r.height - 10 }, animations: 'disabled' });
  return lab.evaluate(async (b64) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d')!; g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, seen = new Map<number, number>();
    for (let i = 0; i < d.length; i += 4) { const k = (d[i]! << 16) | (d[i + 1]! << 8) | d[i + 2]!; seen.set(k, (seen.get(k) ?? 0) + 1); }
    const lum = (k: number) => { const f = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(k >> 16) + 0.7152 * f((k >> 8) & 255) + 0.0722 * f(k & 255); };
    const [ground] = [...seen].sort((a, b) => b[1] - a[1])[0]!, hex = (k: number) => `#${k.toString(16).padStart(6, '0')}`; let best = 1, by = ground;
    for (const [k, n] of seen) { if (n < 4) continue; const a = lum(k), z = lum(ground), v = (Math.max(a, z) + 0.05) / (Math.min(a, z) + 0.05); if (v > best) { best = v; by = k; } }
    return { ratio: Math.round(best * 100) / 100, ink: hex(by), ground: hex(ground) };
  }, shot.toString('base64'));
}
const said = (box: Locator) => box.evaluate((e) => { const p = getComputedStyle(e, '::placeholder'); return { color: p.color, opacity: p.opacity, hint: (e as HTMLInputElement).placeholder }; });

test('1013 the hint in empty boxes, light and dark', async ({ page, baseURL, browser, pageProblems }) => {
  await as(page, baseURL!, 'admin'); const lab = await browser.newPage(), bad: string[] = []; let looks = 0;
  const look = async (box: Locator, what: string, hinted = true) => {
    const p = await painted(page, lab, box), s = await said(box); looks += 1; let without = 1;
    // the same box with no hint: anything else in it (an icon) mustn't be what was measured
    if (hinted) { const old = s.hint; await box.evaluate((e) => { (e as HTMLInputElement).placeholder = ''; }); without = (await painted(page, lab, box)).ratio; await box.evaluate((e, o) => { (e as HTMLInputElement).placeholder = o; }, old); }
    console.log(`O1013 ${who()} ${what} "${s.hint}" painted ${p.ratio}:1 ${p.ink} on ${p.ground}, says ${s.color} at ${s.opacity}, without it ${without}`);
    if (p.ratio < 4.5) bad.push(`${what} "${s.hint}": ${p.ratio}:1 ${p.ink} on ${p.ground}`); if (hinted && without > 1.5) bad.push(`${what} "${s.hint}": something else in the box is ${without}:1`);
    return p.ratio;
  };
  for (const theme of ['light', 'dark'] as const) {
    for (const path of PAGES) {
      await page.goto(path); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined); await showTheme(page, theme);
      const boxes = page.locator('input:placeholder-shown, textarea:placeholder-shown').filter({ visible: true }), n = await boxes.count(); if (n === 0) console.log(`O1013 ${who()} ${theme} ${path}: no box with a hint`);
      for (let i = 0; i < Math.min(n, 2); i += 1) await look(boxes.nth(i), `${theme} ${path}`); await expectAccessible(page);
    }
    // One box in each state
    await page.goto('/purchases/receipts'); const s = page.locator('input[type="search"]:placeholder-shown').filter({ visible: true }).first(); await expect(s).toBeVisible(); await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined); await showTheme(page, theme);
    await s.focus(); await look(s, `${theme} focused`); await s.evaluate((e) => { e.blur(); (e as HTMLInputElement).readOnly = true; }); await look(s, `${theme} read-only`); await s.evaluate((e) => { (e as HTMLInputElement).readOnly = false; (e as HTMLInputElement).disabled = true; }); await look(s, `${theme} disabled`);
    await s.evaluate((e) => { (e as HTMLInputElement).disabled = false; document.adoptedStyleSheets = [...document.adoptedStyleSheets, Object.assign(new CSSStyleSheet(), {})]; document.adoptedStyleSheets.at(-1)!.insertRule('::placeholder { color: #757575 !important; }'); });
    const old = await painted(page, lab, s); console.log(`O1013 ${who()} ${theme} control, the old grey: ${old.ratio}:1 ${old.ink}`); if (theme === 'dark') expect(old.ratio, 'the measure sees the old fault').toBeLessThan(4);
    // Really refused, not only marked: Save on an empty quote
    await page.goto('/sales/quotes/new'); await expect(page.getByLabel('Date', { exact: true })).not.toHaveValue(''); await showTheme(page, theme); await page.locator('form').getByRole('button', { name: /^Save/ }).first().click();
    const item = page.getByRole('combobox', { name: 'Item' }).first(); await expect(item).toHaveAttribute('aria-invalid', 'true'); await look(item, `${theme} invalid`);
    // A date box's own dd/mm/yyyy, and the month box, which is a plain text box with a hint where the browser has no month picker
    await page.goto('/accounts/expenses/new'); const day = page.locator('input[type="date"][name="supplierInvoiceDate"]'); await expect(day).toBeVisible(); await showTheme(page, theme); await expect(day).toHaveValue(''); await look(day, `${theme} empty date`, false);
    await page.goto('/hr/attendance'); const month = page.locator('input[type="month"]').first(); await expect(month).toBeVisible(); await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined); await showTheme(page, theme); await month.fill(''); await look(month, `${theme} empty month`, false);
  }
  await lab.close(); console.log(`O1013 ${who()} ${looks} looks => ${JSON.stringify(bad, null, 1)}`);
  // WebKit's own pictures add a style the page refuses: this test's doing, not the app's
  if (who() === 'webkit') pageProblems.splice(0, pageProblems.length, ...pageProblems.filter((p) => !/apply a stylesheet|style-src-elem blocked/.test(p)));
  expect(looks).toBeGreaterThan(24); expect(bad).toEqual([]);
});
