// Test round only, never merged: do the role list's words overlap in WebKit at 320 px when opened there, or only after the window shrinks?
import type { Page } from '@playwright/test';
import { test } from './fixtures.ts';
import { btn } from './o3.ts';
import { seedRole, stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
const over = (p: Page) => p.evaluate(() => {
  const root = document.querySelector('[role=dialog]') ?? document.querySelector('#main')!, words: { t: string; r: DOMRect; p: string }[] = [], walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) { const e = n.parentElement!; if ((n.textContent ?? '').trim() === '' || !e.checkVisibility() || e.closest('.kit-actions, option, .visually-hidden') !== null || e.closest('thead') !== null) continue; const g = document.createRange(); g.selectNodeContents(n); for (const r of g.getClientRects()) words.push({ t: (n.textContent ?? '').trim().slice(0, 40), r, p: `${e.tagName}.${e.className}` }); }
  const out: unknown[] = []; words.forEach((a, i) => words.slice(i + 1).forEach((b) => { const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top); if (w > 2 && h > 6) out.push([a.t, b.t, Math.round(w), Math.round(h), a.p, b.p]); }));
  return { words: words.length, n: out.length, first: out.slice(0, 4) };
});
test('907 role lists: words over words at 320', async ({ browser, baseURL }) => {
  test.setTimeout(180_000); for (const k of ['a', 'b', 'c', 'd', 'e', 'f']) await seedRole(`t_long_${k}`, `T approves credit notes and nothing else ${k}`, ['session:read']);
  for (const [path, opens] of [['/admin/roles', 'New role'], ['/admin/users', 'Invite a person'], ['/admin/roles/admin', null]] as const) for (const from of [320, 1366]) {
    const context = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL!, viewport: { width: from, height: 640 } }), page = await context.newPage(); await page.goto(path); await page.waitForTimeout(1500);
    if (opens !== null) { await btn(page, opens).first().click(); await page.getByRole('dialog').waitFor(); } if (from !== 320) await page.setViewportSize({ width: 320, height: 640 }); await page.waitForTimeout(400);
    const now = await over(page); await page.waitForTimeout(1500); const later = await over(page); await page.evaluate(() => { document.body.style.display = 'none'; void document.body.offsetHeight; document.body.style.display = ''; }); const anew = await over(page);
    console.log(`O907R ${test.info().project.name} ${path} loaded at ${from} => ${JSON.stringify({ now, later: later.n, laidOutAnew: anew.n })}`); await context.close();
  }
});
