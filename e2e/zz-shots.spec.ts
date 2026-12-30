// Throwaway (RAD-277): pictures of the screens, for the scratch PR only. Never merged.
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from '@playwright/test';
import pg from 'pg';
import { apiSignIn, seedPerson, seedRole } from './people.ts';

const OUT = fileURLToPath(new URL('./test-results/shots', import.meta.url));

test('pictures', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const db = new pg.Client({ connectionString: process.env['E2E_SEED_DATABASE_URL']! });
  await db.connect();
  const all = (await db.query<{ permission: string }>('select distinct permission from radcore.role_grants')).rows.map((r) => r.permission);
  await db.end();
  await seedRole('look_all', 'E2E look', all);
  const person = await seedPerson('look_all', { name: 'Test Person' });
  const state = await (await apiSignIn(baseURL!, person.email)).storageState();
  mkdirSync(OUT, { recursive: true });
  const wide: string[] = [];
  for (const [size, colorScheme, width, height] of [['1366', 'light', 1366, 768], ['360', 'light', 360, 740], ['320', 'light', 320, 640], ['dark', 'dark', 1366, 768]] as const) {
    const context = await browser.newContext({ storageState: state, colorScheme, viewport: { width, height }, baseURL });
    // The app is light unless chosen otherwise (lib/theme.ts), whatever the device says.
    await context.addInitScript((theme) => localStorage.setItem('radcore-theme', theme), colorScheme);
    // GitHub's machine has no bold in its default font; show the pages in one that has, so weights can be judged.
    await context.addInitScript(() => addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--font-sans', '"Liberation Sans", sans-serif')));
    const page = await context.newPage();
    const shoot = async (name: string) => {
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${OUT}/${name}-${size}.png` });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) wide.push(`${name} ${size}: ${over}px`);
    };
    const paths = size === 'dark' ? [['invoices', '/sales/invoices'], ['parties', '/admin/parties']]
      : [['invoices', '/sales/invoices'], ['parties', '/admin/parties'], ['items', '/admin/items'], ['orders', '/sales/orders'],
        ['empty', '/purchases/returns'], ['approvals', '/sales/approvals']];
    for (const [name, path] of paths) {
      await page.goto(path!);
      await page.getByRole('heading', { level: 1 }).waitFor();
      await shoot(name!);
    }
    if (size !== 'dark') {
      await page.goto('/admin/parties');
      await page.locator('.kit-table tbody a').first().click();
      await page.waitForURL(/\/admin\/parties\/.+/);
      await shoot('party');
    }
    await context.close();
  }
  // The extra pages the reviewers asked for: quick bill, both boards at two widths, and four apps on a narrow phone.
  for (const [width, height, pages] of [
    [1366, 768, [['quick-bill', '/sales/quick-bill'], ['job-board', '/workshop/jobs/board'], ['lead-board', '/crm/board']]],
    [1920, 1080, [['job-board', '/workshop/jobs/board'], ['lead-board', '/crm/board']]],
    [320, 640, [['quick-bill', '/sales/quick-bill'], ['accounts', '/accounts/payments'], ['people', '/hr/employees'], ['inventory', '/stock/on-hand'], ['tasks', '/tasks']]],
  ] as const) {
    const context = await browser.newContext({ storageState: state, viewport: { width, height }, baseURL });
    await context.addInitScript(() => addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--font-sans', '"Liberation Sans", sans-serif')));
    const page = await context.newPage();
    for (const [name, path] of pages) {
      await page.goto(path);
      await page.getByRole('heading', { level: 1 }).first().waitFor();
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${OUT}/${name}-${width}.png` });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) wide.push(`${name} ${width}: ${over}px`);
    }
    await context.close();
  }
  writeFileSync(`${OUT}/overflow.txt`, wide.join('\n') || 'none');
});
