// Test round only, never merged (RAD-277): the two parts the page sweep leaves out. Made-up data only; writes are cut before they leave.
// 1. The menus of every built-in role at 320 px: just the pages the role may open, whole and in reach, each opening without a refusal.
// 2. Every button on the three admin pages with one for each row (the sweep stops after 45), its menu and its dialogs.
import type { BrowserContext, Page } from '@playwright/test';
import { menuFor, NAV, pagesFor } from '../apps/web/components/shell/nav.ts';
import { t } from '../apps/web/lib/i18n/index.ts';
import { seriousA11yIssues, expect, test } from './fixtures.ts';
import { apiSignIn, builtInRoles, seedPerson, stateFor } from './people.ts';
import { sql } from './o3.ts';

/** Words that may be a refusal or only help beside the page's own content: printed to be read, never a fault by themselves. */
const HINT = /permission|you may not|your role|can’t (see|open)|don’t have|isn’t yours|not allowed|ask (your admin|someone)/i;
/** The app's own words for a whole page that isn't this person's. */
const REFUSED = (['state.noAccess', 'state.noSave', 'dash.noAccess', 'crm.setup.cannot', 'hr.pr.noAccess', 'hr.sp.cannot', 'tasks.forbidden', 'books.vyapar.none'] as const).map((k) => t(k).replace(/\s+/g, ' '));
const engine = () => test.info().project.name;
const settle = async (page: Page) => {
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
  await page.waitForFunction(() => ![...document.querySelectorAll('#main *')].some((e) => e.childElementCount === 0 && /^Loading/.test((e.textContent ?? '').trim()) && (e as HTMLElement).checkVisibility()), undefined, { timeout: 8000 }).catch(() => undefined);
};
/** Anything but a read is cut; the reads that go by POST end in /find. */
const readOnly = (c: BrowserContext) => c.route('**/api/**', (r) => (r.request().method() === 'GET' || new URL(r.request().url()).pathname.endsWith('/find') ? r.fallback() : r.abort('aborted')));
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('every role’s menus at 320 px', async ({ browser, baseURL }) => {
  test.skip(process.env['SWEEP_ONLY'] !== undefined && process.env['SWEEP_ONLY'] !== ''); test.setTimeout(50 * 60_000);
  const faults: string[] = [];
  for (const { key } of await builtInRoles()) {
    const held = (await sql('select permission from radcore.role_grants where role = $1', [key])).map((r) => String(r['permission']));
    const api = await apiSignIn(baseURL!, (await seedPerson(key, { name: `Menus ${key}` })).email);
    const context = await browser.newContext({ baseURL: baseURL!, viewport: { width: 320, height: 640 }, storageState: await api.storageState() });
    await api.dispose(); await readOnly(context);
    const page = await context.newPage(), refused: string[] = [];
    page.on('response', (r) => { if (r.status() === 403 || r.status() >= 500) refused.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`); });
    const apps = NAV.filter((i) => i.label !== 'nav.home' && menuFor([i], held).length > 0);
    let opened = 0;
    for (const app of apps) {
      const pages = pagesFor(app, held), said = (what: string) => { faults.push(`${key}, ${t(app.label)}: ${what}`); };
      for (const [n, p] of pages.entries()) {
        try {
          refused.length = 0; await page.goto(p.href); await settle(page); opened += 1;
          const text = (await page.locator('#main').innerText()).replace(/\s+/g, ' ');
          const no = REFUSED.find((x) => text.includes(x)), hint = HINT.exec(text);
          if (no !== undefined) said(`${p.href} is in the menu but refuses: ${no}`);
          else if (hint !== null) console.log(`ROLEHINT ${engine()} ${key} ${p.href} => ${text.slice(Math.max(0, hint.index - 90), hint.index + 90)}`);
          if (refused.length > 0) said(`${p.href}: ${[...new Set(refused)].join(', ')}`);
          if (await sideways(page) > 0) said(`${p.href} is ${await sideways(page)} px too wide`);
          if (n > 0) continue; // the menu is the same on each page of an app
          const button = page.getByRole('navigation', { name: 'Main menu' }).getByRole('button', { name: 'Menu', exact: true });
          await button.click();
          const items = page.getByRole('menuitem'); await items.first().waitFor();
          const names = (await items.allInnerTexts()).map((x) => x.trim()), want = pages.map((x) => t(x.label));
          if (JSON.stringify(names.toSorted()) !== JSON.stringify(want.toSorted())) said(`the menu holds ${JSON.stringify(names)}, not ${JSON.stringify(want)}`);
          if (await page.locator('[role="menuitem"][aria-current="page"]').count() !== 1) said(`${await page.locator('[role="menuitem"][aria-current="page"]').count()} entries marked as the present page`);
          for (let i = 0; i < names.length; i += 1) {
            const bad = await items.nth(i).evaluate((e) => {
              e.scrollIntoView({ block: 'nearest', behavior: 'instant' }); const r = e.getBoundingClientRect(), out: string[] = [];
              if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5) out.push(`off the screen ${[r.left, r.top, r.right, r.bottom].map(Math.round).join()}`);
              if (e.scrollWidth > e.clientWidth + 1) out.push('its words are cut');
              if (r.height < 24) out.push(`only ${Math.round(r.height)} px high`);
              const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (top === null || !e.contains(top)) out.push('covered'); return out; });
            if (bad.length > 0) said(`"${names[i]}": ${bad.join('; ')}`);
          }
          if (app === apps[0]) for (const x of await seriousA11yIssues(page)) said(`with the menu open: ${x}`);
          await page.keyboard.press('Escape'); await expect(items).toHaveCount(0);
          // Asked for a moment, not once: the menu hands the cursor back just after it has gone.
          await expect(button).toBeFocused({ timeout: 2000 }).catch(() => said('the cursor does not go back to Menu'));
        } catch (e) { said(`${p.href}: THE CHECK BROKE: ${String(e).slice(0, 250)}`); }
      }
    }
    console.log(`ROLEMENU ${engine()} ${key}: ${apps.length} apps, ${opened} pages opened`);
    await context.close();
  }
  console.log(`ROLEMENU ${engine()} faults => ${JSON.stringify(faults, null, 1)}`);
  expect(faults).toEqual([]);
});

test('every button on the three admin pages', async ({ browser, baseURL }) => {
  test.setTimeout(50 * 60_000);
  for (let n = 0; n < 50; n += 1) await seedPerson('sales', { name: `Row person ${n}` }); // more rows than the sweep presses
  const context = await browser.newContext({ baseURL: baseURL!, viewport: { width: 1366, height: 800 }, storageState: stateFor('admin') });
  await readOnly(context);
  const page = await context.newPage(), faults: string[] = [], failed: string[] = [];
  page.on('response', (r) => { if (r.status() >= 400) failed.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`); });
  page.on('pageerror', (e) => { failed.push(`error: ${e.message}`); });
  const shut = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  const dialog = async (from: string, said: (what: string) => void) => {
    await shut.waitFor(); await expect(shut.getByText('Loading', { exact: false })).toHaveCount(0);
    if (!(await shut.evaluate((d) => d.contains(document.activeElement)))) said(`${from}: the cursor is not in the dialog`);
    for (const [width, height] of [[1366, 800], [320, 640]] as const) {
      await page.setViewportSize({ width, height });
      for (const b of await shut.getByRole('button').filter({ visible: true }).all()) {
        const bad = await b.evaluate((e) => { e.scrollIntoView({ block: 'nearest', behavior: 'instant' }); const r = e.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5 ? 'off the screen' : e.scrollWidth > e.clientWidth + 1 ? 'its words are cut' : top === null || !(e.contains(top) || top.contains(e)) ? 'covered' : ''; });
        if (bad !== '') said(`${from}, ${width} px, "${(await b.innerText()).trim() || await b.getAttribute('aria-label')}": ${bad}`);
      }
      if (await sideways(page) > 0) said(`${from}: the page is ${await sideways(page)} px too wide at ${width}`);
    }
    await page.setViewportSize({ width: 1366, height: 800 });
    await page.keyboard.press('Escape');
    await expect(shut, `${from}: Escape shuts it`).toHaveCount(0);
  };
  for (const [path, all] of [['/admin/settings', true], ['/admin/users', false], ['/admin/sessions', true]] as const) {
    if (!new RegExp(process.env['SWEEP_ONLY'] ?? '').test(path)) continue;
    const said = (what: string) => { faults.push(`${path} ${what}`); };
    await page.goto(path); await settle(page);
    const more = page.locator('#main').getByRole('button', { name: /^(Show|Load) more/ });
    for (let n = 0; n < 10 && await more.isVisible(); n += 1) { await more.click({ timeout: 8000 }).catch(() => undefined); await settle(page); } // the button may leave with its last page
    page.setDefaultTimeout(20_000);
    const rows = page.locator('#main tbody').getByRole('button'), count = await rows.count(), seen = new Set<string>(); let dialogs = 0;
    for (let n = 0; n < count; n += 1) {
      const row = rows.nth(n), name = (await row.getAttribute('aria-label')) ?? (await row.innerText()).trim(); failed.length = 0;
      try {
        await row.click();
        const items = page.getByRole('menuitem'); await items.first().or(shut).waitFor();
        if (await items.count() === 0) { await dialog(name, said); dialogs += 1; }
        else {
          const names = (await items.and(page.locator(':not([aria-disabled="true"])')).allInnerTexts()).map((x) => x.trim());
          await page.keyboard.press('Escape'); await expect(items).toHaveCount(0);
          // Each setting has a form of its own; a person's dialogs are the same for all, so each kind once.
          for (const item of names) {
            if (!all && seen.has(item)) continue; seen.add(item);
            await row.click(); await page.getByRole('menuitem', { name: item, exact: true }).click(); await dialog(`${name}, ${item}`, said); dialogs += 1;
          }
        }
        await expect(row).toBeFocused({ timeout: 2000 }).catch(() => said(`${name}: the cursor does not go back to it`));
        if (failed.length > 0) said(`${name}: ${[...new Set(failed)].join(', ')}`);
      } catch (e) { said(`${name}: THE CHECK BROKE: ${String(e).slice(0, 250)}`); await page.setViewportSize({ width: 1366, height: 800 }); await page.goto(path); await settle(page); }
    }
    console.log(`ADMINROWS ${engine()} ${path}: ${count} row buttons pressed, ${dialogs} dialogs`);
    if (count === 0) said('no row buttons at all');
  }
  await context.close();
  console.log(`ADMINROWS ${engine()} faults => ${JSON.stringify(faults, null, 1)}`);
  expect(faults).toEqual([]);
});
