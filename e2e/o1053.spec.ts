// Test round only (#1053): a lead's "Mark as lost" and "Mark as converted", tried as a person does at 1366 and 390 px. Made-up data.
import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from './fixtures.ts';
import { as, btn, call, narrow } from './o3.ts';

for (const width of [1366, 390]) test(`1053 a lead lost and converted at ${width} px`, async ({ page, baseURL }) => {
  await page.setViewportSize({ width, height: 800 });
  const { api } = await as(page, baseURL!, 'admin'), u = randomUUID().slice(0, 6), reason = `Too dear ${u}`;
  await call(api, 'post', '/lead-lists/lost-reasons', { label: reason });
  const lead = await call<{ id: string }>(api, 'post', '/leads', { phone: `9${randomInt(100_000_000, 999_999_999)}`, name: `Made lead ${u}`, source: 'manual' });
  await page.goto(`/crm/leads/${lead.id}`);
  const won = btn(page, 'Mark as converted'), lost = btn(page, 'Mark as lost'), dialog = page.getByRole('dialog'), h1 = page.getByRole('heading', { level: 1 });
  const lay = async (when: string) => {
    const all = await page.locator('#main .kit-actions, #main header').filter({ has: page.getByRole('button', { name: 'Record a follow-up' }) }).last().locator('button, a.kit-button').filter({ visible: true }).evaluateAll((l) => l.map((e) => {
      const r = e.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { name: (e.getAttribute('aria-label') ?? e.textContent ?? '').trim(), at: [r.left, r.top, r.right, r.bottom].map(Math.round), cut: e.scrollWidth > e.clientWidth + 1, off: r.left < 0 || r.right > innerWidth, covered: top === null || !e.contains(top) }; }));
    console.log(`O1053 ${width} ${when} => ${JSON.stringify(all)} sideways ${await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)}`);
    await page.screenshot({ path: `e2e/shots/o1053-${width}-${when}.png` });
    expect(all.filter((b) => b.cut || b.off || b.covered)).toEqual([]);
    for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) expect(Math.min(a.at[2]!, b.at[2]!) > Math.max(a.at[0]!, b.at[0]!) && Math.min(a.at[3]!, b.at[3]!) > Math.max(a.at[1]!, b.at[1]!), `${a.name} over ${b.name}`).toBe(false);
  };
  await expect(won).toBeVisible(); await expect(lost).toBeVisible(); await expect(btn(page, 'Mark as won')).toHaveCount(0);
  await lay('new');
  await btn(page, 'More').click(); console.log(`O1053 ${width} More => ${JSON.stringify(await page.getByRole('menuitem').allInnerTexts())}`);
  await expect(page.getByRole('menuitem', { name: 'Mark as lost' })).toHaveCount(0); await page.keyboard.press('Escape');
  // Lost: Escape leaves the lead as it was and gives the cursor back; without a reason it is refused; with one it is lost.
  await lost.click(); await expect(dialog).toBeVisible(); await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0); await expect(lost).toBeFocused(); await expect(won).toBeVisible();
  await lost.press('Enter'); await dialog.getByRole('button', { name: 'Move it' }).click(); await expect(dialog.getByLabel('Why it was lost')).toBeFocused(); await expect(dialog).toBeVisible();
  await page.screenshot({ path: `e2e/shots/o1053-${width}-lost.png` });
  await dialog.getByLabel('Why it was lost').selectOption({ label: reason }); await dialog.getByRole('button', { name: 'Move it' }).click();
  await expect(dialog).toHaveCount(0); await expect(lost).toHaveCount(0); await expect(won).toBeVisible(); await expect(page.locator('#main')).toContainText(reason); await expect(h1).toBeFocused();
  await lay('lost');
  // Converted by a real press; the button goes, the other comes back, and a reload says the same.
  await won.click(); await expect(won).toHaveCount(0); await expect(lost).toBeVisible(); await expect(h1).toBeFocused();
  await page.reload(); await expect(lost).toBeVisible(); await expect(won).toHaveCount(0); await expect(page.getByRole('list', { name: 'Stage' }).getByRole('listitem').last()).toHaveText('Converted (now)');
  await lay('converted'); await narrow(page);
});
