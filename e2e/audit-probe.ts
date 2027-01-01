// Test round only: how far apart "Changed by" and "Change" stand on /admin/audit, from the first paint and once settled.
import { expect, test } from './fixtures.ts';
import { as } from './o3.ts';
test('audit probe: the two boxes over time, and settled at every width near 1366', async ({ page, baseURL }) => {
  test.setTimeout(240_000); await as(page, baseURL!, 'admin'); await page.setViewportSize({ width: 1366, height: 768 });
  await page.addInitScript(() => { const seen: string[] = []; (window as never as { seen: string[] }).seen = seen; const t0 = performance.now(); let last = '';
    const look = () => { const p = document.querySelector('[role="tabpanel"]:not([hidden])'); const at = (n: string) => [...(p?.querySelectorAll('label') ?? [])].find((l) => l.textContent?.trim() === n); const box = (n: string) => { const l = at(n) as HTMLLabelElement | undefined; return l?.control?.getBoundingClientRect(); };
      const a = box('Changed by'), b = box('Change'); const now = a && b ? `${a.y.toFixed(1)}/${b.y.toFixed(1)} apart ${(a.y - b.y).toFixed(1)}, rows ${document.querySelectorAll('tr[data-row]').length}, wide ${document.documentElement.clientWidth}, font ${document.fonts.status}` : 'none'; if (now !== last) { seen.push(`${Math.round(performance.now() - t0)} ms: ${now}`); last = now; } requestAnimationFrame(look); }; requestAnimationFrame(look); });
  for (let i = 0; i < 3; i++) { await page.goto('/admin/audit'); await expect(page.locator('tr[data-row]').first()).toBeVisible({ timeout: 20_000 }); await page.waitForTimeout(2500); console.log(`O1134 audit, load ${i + 1} => ${JSON.stringify(await page.evaluate(() => (window as never as { seen: string[] }).seen))}`); }
  const apart: string[] = []; const pair = page.getByRole('tabpanel').getByLabel('Changed by', { exact: true }).or(page.getByRole('tabpanel').getByLabel('Change', { exact: true }));
  for (let width = 1240; width <= 1480; width += 6) { await page.setViewportSize({ width, height: 768 }); await page.waitForTimeout(150); apart.push(`${width}: ${await pair.evaluateAll(([a, b]) => (a!.getBoundingClientRect().y - b!.getBoundingClientRect().y).toFixed(1))}`); }
  console.log(`O1134 audit, settled => ${JSON.stringify(apart)}`);
});
