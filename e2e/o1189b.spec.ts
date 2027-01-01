// Test round only (#1189): the jobs board's cards hold a long time left on a laptop. Real jobs; only their clocks are made long. Made-up data.
import { expect, test } from './fixtures.ts';
import { main } from './o3.ts';
import { stateFor } from './people.ts';
import { bothThemes, rows } from './rows.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 300_000 });
const DAY = 86_400_000, CLOCKS = [['approaching', 123 * DAY + 22 * 3_600_000], ['normal', 45 * DAY + 23 * 3_600_000], ['at_risk', 12 * DAY + 11 * 3_600_000], ['overdue', -(128 * DAY + 23 * 3_600_000)], ['approaching', 59 * 60_000]] as const;
let made: Awaited<ReturnType<typeof rows>>;
test.beforeAll(async ({ baseURL }) => { test.setTimeout(300_000); made = await rows(baseURL!); });
for (const [path, where] of [['/workshop/jobs/board', '.board-card'], ['/workshop/jobs', 'tbody tr']] as const) test(`a long time left stays in its ${where} on ${path}`, async ({ page }) => {
  await page.route('**/api/jobs/queue*', async (r) => { const res = await r.fetch(), body = (await res.json()) as { jobs: { clock: unknown }[] };
    body.jobs.forEach((j, n) => { const [state, leftMs] = CLOCKS[n % CLOCKS.length]!; j.clock = { kind: 'diagnosis', dueAt: new Date(Date.now() + leftMs).toISOString(), leftMs, allowedMs: 150 * DAY, state }; }); await r.fulfill({ response: res, json: body }); });
  await page.goto(path); await expect(main(page).getByRole('link', { name: made.jobs[0]! }).first()).toBeVisible({ timeout: 30_000 }); await expect(main(page).getByText('Approaching: 123 d 22 h left').first()).toBeVisible();
  for (const width of [1920, 1366, 1280, 1279, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(250);
    const out = await page.evaluate((card) => { const bad: string[] = []; let seen = 0;
      for (const c of document.querySelectorAll<HTMLElement>(`#main ${card}`)) { const q = c.getBoundingClientRect(), walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) { const e = n.parentElement!; if ((n.textContent ?? '').trim() === '' || !e.checkVisibility() || e.closest('.visually-hidden, option')) continue; const range = document.createRange(); range.selectNodeContents(n); for (const t of range.getClientRects()) if (t.width > 1 && (t.right > q.right + 1 || t.left < q.left - 1)) bad.push(`${(n.textContent ?? '').slice(0, 34)} by ${Math.round(t.right - q.right)}`); }
        for (const b of c.querySelectorAll<HTMLElement>('progress, button, select')) { seen++; if (b.checkVisibility() && b.getBoundingClientRect().right > q.right + 1) bad.push(`${b.tagName} out`); } }
      return { bad: [...new Set(bad)].slice(0, 8), seen, past: (() => { const b = document.querySelector<HTMLElement>('.board'); return b ? b.scrollWidth - b.clientWidth : null; })(), column: Math.round(document.querySelector('.board-column')?.getBoundingClientRect().width ?? 0), side: document.documentElement.scrollWidth - innerWidth }; }, where);
    console.log(`O1189b ${test.info().project.name} ${path} ${width} => ${JSON.stringify(out)}`); expect.soft(out.bad, `${path} at ${width}`).toEqual([]); expect.soft(out.side, `${path} at ${width}`).toBeLessThanOrEqual(0); expect(out.seen).toBeGreaterThan(0);
    await page.screenshot({ path: `e2e/shots/o1189b-${where === '.board-card' ? 'board' : 'list'}-${width}-${test.info().project.name}.png` });
  }
  await page.setViewportSize({ width: 1366, height: 800 }); await bothThemes(page);
});
