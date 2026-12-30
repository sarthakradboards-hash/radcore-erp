// Throwaway (RAD-277): pictures of the screens, for the scratch PR only. Never merged.
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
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
  await seedRole('look_stock', 'E2E stock look', ['session:read', 'stock:read']);
  const stockOnly = await (await apiSignIn(baseURL!, (await seedPerson('look_stock', { name: 'Test Stock' })).email)).storageState();
  const wide: string[] = [];
  for (const [size, colorScheme, width, height] of [['1366', 'light', 1366, 768], ['768', 'light', 768, 900], ['360', 'light', 360, 740], ['320', 'light', 320, 640], ['dark', 'dark', 1366, 768]] as const) {
    const context = await browser.newContext({ storageState: state, colorScheme, viewport: { width, height }, baseURL });
    // The app is light unless chosen otherwise (lib/theme.ts), whatever the device says.
    await context.addInitScript((theme) => localStorage.setItem('radcore-theme', theme), colorScheme);
    // GitHub's machine has no bold in its default font; show the pages in one that has, so weights can be judged.
    await context.addInitScript(() => addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--font-sans', '"Liberation Sans", sans-serif')));
    const page = await context.newPage();
    // The longest stage word, and on `over` the warranty's longest words.
    let over_ = false;
    await page.route('**/api/service/units/**', async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { jobs: { status: string }[] | null; warranty: { status: string; until: string | null; why: string | null } };
      if (body.jobs?.[0] !== undefined) body.jobs[0].status = 'approval';
      if (over_ && body.warranty.until !== null) body.warranty.status = 'out_of_warranty';
      await route.fulfill({ response: res, json: body });
    });
    const shoot = async (name: string) => {
      await page.waitForLoadState('networkidle');
      await page.screenshot({ path: `${OUT}/${name}-${size}.png` });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (over > 0) wide.push(`${name} ${size}: ${over}px`);
    };
    const unit = JSON.parse(readFileSync('e2e/unit-shot.json', 'utf8')) as { path: string; unsold: string };
    const full = async (name: string) => {
      await page.getByRole('heading', { level: 2 }).first().waitFor();
      await shoot(name);
      await page.screenshot({ path: `${OUT}/${name}-full-${size}.png`, fullPage: true });
    };
    await page.goto(unit.path);
    await full('unit');
    over_ = true;
    await page.reload();
    await full('unit-over');
    over_ = false;
    await page.goto('/');
    await page.getByRole('button', { name: 'Find', exact: true }).click();
    await page.getByRole('dialog', { name: 'Search' }).getByRole('searchbox').fill(unit.unsold);
    await page.getByRole('dialog', { name: 'Search' }).locator('a[href^="/stock/units/"]').waitFor();
    await shoot('search');
    await page.getByRole('dialog', { name: 'Search' }).locator('a[href^="/stock/units/"]').click();
    await full('unsold');
    const narrow = await browser.newContext({ storageState: stockOnly, colorScheme, viewport: { width, height }, baseURL });
    await narrow.addInitScript((theme) => localStorage.setItem('radcore-theme', theme), colorScheme);
    await narrow.addInitScript(() => addEventListener('DOMContentLoaded', () => document.documentElement.style.setProperty('--font-sans', '"Liberation Sans", sans-serif')));
    const other = await narrow.newPage();
    await other.goto(unit.path);
    await other.getByRole('heading', { level: 2 }).first().waitFor();
    await other.screenshot({ path: `${OUT}/unit-no-rights-${size}.png`, fullPage: true });
    await narrow.close();
    await context.close();
  }
  writeFileSync(`${OUT}/overflow.txt`, wide.join('\n') || 'none');
});
