// Test round only, never merged: where the × and the Name box are on /hr/leave-types (numbers for the author).
import { test } from './fixtures.ts';
import { btn } from './o3.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test('907 leave types: the × and the Name box', async ({ page }) => {
  for (const h of [640, 480]) for (const how of ['Add a leave type', /^Edit /] as const) {
    await page.setViewportSize({ width: 1366, height: 800 }); await page.goto('/hr/leave-types'); await (typeof how === 'string' ? btn(page, how).first() : page.getByRole('button', { name: how }).first()).click(); const d = page.getByRole('dialog'); await d.waitFor();
    await page.setViewportSize({ width: 320, height: h }); await page.waitForTimeout(300);
    const at = async (when: string) => console.log(`O907M ${test.info().project.name} 320x${h} ${String(how)} ${when} => ${JSON.stringify(await d.evaluate((e) => {
      const f = e.querySelector('form')!, n = e.querySelector('input[name="name"]')!, x = e.querySelector('.kit-dialog-close')!, box = (q: Element) => { const r = q.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map((v) => Math.round(v * 10) / 10); };
      const fr = box(f), nr = box(n), xr = box(x), seen = [Math.max(nr[0]!, fr[0]!), Math.max(nr[1]!, fr[1]!), Math.min(nr[2]!, fr[2]!), Math.min(nr[3]!, fr[3]!)];
      const top = document.elementFromPoint((xr[0]! + xr[2]!) / 2, (xr[1]! + xr[3]!) / 2);
      return { dialog: box(e), title: box(e.querySelector('.kit-dialog-title')!), x: xr, name: nr, form: fr, nameInSight: seen, dialogScroll: e.scrollTop, formScroll: f.scrollTop, overlapInSight: Math.min(xr[2]!, seen[2]!) - Math.max(xr[0]!, seen[0]!) > 0 && Math.min(xr[3]!, seen[3]!) - Math.max(xr[1]!, seen[1]!) > 0, topAtX: top?.tagName + ' ' + (top?.getAttribute('aria-label') ?? '') }; }))}`);
    await at('opened'); for (const b of await d.getByRole('button').all()) await b.evaluate((e) => e.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })); await at('after scrolling to each button'); await d.locator('input[name="name"]').focus(); await at('Name focused');
  }
});
