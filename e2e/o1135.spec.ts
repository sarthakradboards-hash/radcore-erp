// Test round only (#1135: D-077, D-078, follow-up dates on a lead). Made-up data.
import { randomInt } from 'node:crypto';
import type { Page } from '@playwright/test';
import { formatDate, indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, call, enc, main, showTheme, sql, today } from './o3.ts';
import { behind, u } from './o250.ts';
test.use({ actionTimeout: 15_000, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 180_000 });
const say = (what: string, v: unknown) => console.log(`O1135 ${what} => ${JSON.stringify(v)}`);
const day = (n: number) => indiaDate(new Date(Date.now() + n * 86_400_000)), PAST = day(-1), OLD = day(-9), SOON = day(3), WORDS = /Choose today or a later day/;
const phone = () => `9${String(randomInt(100_000_000, 999_999_999))}`; let reason = '';
test.beforeAll(async ({ browser, baseURL }) => { await behind(browser, baseURL!, async (r) => { reason = (await call<{ id: string }>(r, 'post', '/lead-lists/lost-reasons', { label: `Reason ${u}` })).id; }); });
const row = async (id: string) => { const [r] = await sql('select stage, follow_up_on::text as on, notes, (select count(*)::int from radcore.lead_activities a where a.lead_id = l.id) acts from radcore.leads l where id = $1', [id]); return r as { stage: string; on: string | null; notes: string | null; acts: number }; };
const lead = async (page: Page, name: string) => (await call<{ id: string }>(page.request, 'post', '/leads', { phone: phone(), name: `${name} ${u}`, source: 'manual' })).id;
const open = async (page: Page, id: string) => { await page.goto(`/crm/leads/${id}`); await expect(main(page).getByRole('button', { name: 'Record a follow-up' })).toBeVisible({ timeout: 20_000 }); };
const more = async (page: Page, name: string) => { await main(page).getByRole('button', { name: 'More', exact: true }).click(); await page.getByRole('menuitem', { name, exact: true }).click(); return page.getByRole('dialog'); };
const fact = (page: Page) => main(page).locator('dt', { hasText: /^Next follow-up$/ }).locator('xpath=following-sibling::dd[1]');
/** Sent straight to the server, as another program would: its status and code. */
const send = async (page: Page, method: 'patch' | 'post', path: string, data: object) => { const r = await page.request[method](`/api${path}`, { data, headers: { 'idempotency-key': crypto.randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT']}` } }); return `${r.status()} ${r.ok() ? 'ok' : ((await r.json()) as { error: { code: string } }).error.code}`; };

test('1135 recording a follow-up: a past day refused and what was typed kept; today, a later day and none are kept', async ({ page, baseURL }, info) => {
  await as(page, baseURL!, 'sales'); const id = await lead(page, 'Asha'); await open(page, id); const before = await row(id);
  await main(page).getByRole('button', { name: 'Record a follow-up' }).click(); const d = page.getByRole('dialog'), on = d.getByLabel('Next follow-up on'); say('earliest day the calendar offers', await on.getAttribute('min')); expect(await on.getAttribute('min')).toBe(today);
  await d.getByLabel('What happened').fill('Rang twice'); await on.fill(PAST); await d.getByRole('button', { name: 'Record it' }).click(); await expect(d.getByText(WORDS).first()).toBeVisible(); say('refused with', { alerts: await d.getByRole('alert').allInnerTexts(), all: await d.getByText(WORDS).allInnerTexts(), boxMarked: await on.getAttribute('aria-invalid'), cursor: await on.evaluate((e) => e === document.activeElement) }); await expect(on).toHaveAttribute('aria-invalid', 'true');
  await showTheme(page, 'dark'); await expectAccessible(page); await page.screenshot({ path: `shots/o1135-${info.project.name}-past-dark.png` }); await showTheme(page, 'light');
  await expect(d.getByLabel('What happened')).toHaveValue('Rang twice'); await expect(on).toHaveValue(PAST); expect(await row(id)).toEqual(before);
  await on.fill(today); await d.getByRole('button', { name: 'Record it' }).click(); await expect(d).toHaveCount(0); await expect(fact(page)).toHaveText(formatDate(today)); expect(await row(id)).toMatchObject({ on: today, stage: 'contacted' });
  for (const next of [SOON, '']) { await main(page).getByRole('button', { name: 'Record a follow-up' }).click(); await on.fill(next); await d.getByRole('button', { name: 'Record it' }).click(); await expect(d).toHaveCount(0); await expect(fact(page)).toHaveText(next === '' ? 'None planned' : formatDate(next)); expect((await row(id)).on).toBe(next === '' ? null : next); }
  say('server, past', await send(page, 'post', `/leads/${id}/follow-up`, { id, nextOn: PAST })); expect(await send(page, 'post', `/leads/${id}/follow-up`, { id, nextOn: PAST })).toContain('past_follow_up');
});
test('1135 the lead\'s details: a past day already kept stays, another is refused, and it can be cleared', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'sales'); const id = await lead(page, 'Bela'); await sql('update radcore.leads set follow_up_on = $2 where id = $1', [id, OLD]); await open(page, id);
  const save = async (fill: (d: ReturnType<Page['getByRole']>) => Promise<void>) => { const d = await more(page, 'Edit details'); await fill(d); await d.getByRole('button', { name: 'Save', exact: true }).click(); return d; };
  let d = await save(async (x) => { await expect(x.getByLabel('Next follow-up')).toHaveValue(OLD); await x.getByLabel('Notes').fill('Wants blue'); }); await expect(d).toHaveCount(0); expect(await row(id)).toMatchObject({ on: OLD, notes: 'Wants blue' });
  d = await save(async (x) => { await x.getByLabel('Next follow-up').fill(PAST); await x.getByLabel('Notes').fill('Wants red'); }); await expect(d.getByText(WORDS).first()).toBeVisible(); await expect(d.getByLabel('Next follow-up')).toHaveAttribute('aria-invalid', 'true'); await expect(d.getByLabel('Notes')).toHaveValue('Wants red'); expect(await row(id)).toMatchObject({ on: OLD, notes: 'Wants blue' });
  await d.getByLabel('Next follow-up').fill(today); await d.getByRole('button', { name: 'Save', exact: true }).click(); await expect(d).toHaveCount(0); expect(await row(id)).toMatchObject({ on: today, notes: 'Wants red' });
  d = await save(async (x) => { await x.getByLabel('Next follow-up').fill(''); }); await expect(d).toHaveCount(0); expect((await row(id)).on).toBe(null);
  expect(await send(page, 'patch', `/leads/${id}`, { id, followUpOn: PAST })).toContain('past_follow_up'); expect((await row(id)).on).toBe(null);
});
test('1135 back from lost or converted: due today and in the list, unless it has a day; other moves add none', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'sales'); const move = async (stage: string) => { const d = await more(page, 'Move to a stage'); await d.getByRole('radio', { name: stage, exact: true }).check(); await d.getByRole('button', { name: 'Move it' }).click(); await expect(d).toHaveCount(0); };
  for (const end of ['lost', 'converted'] as const) {
    const id = await lead(page, end === 'lost' ? 'Chitra' : 'Dev'); await call(page.request, 'post', `/leads/${id}/follow-up`, { id, nextOn: SOON }); await call(page.request, 'post', `/leads/${id}/stage`, { id, stage: end, ...(end === 'lost' ? { lostReasonId: reason } : {}) }); expect(await row(id)).toMatchObject({ stage: end, on: null });
    await open(page, id); await expect(fact(page)).toHaveText('None planned'); await move('Interested'); await expect(page.getByText('Moved to Interested. Its follow-up is due today.').first()).toBeAttached(); await expect(fact(page)).toHaveText(formatDate(today)); expect(await row(id)).toMatchObject({ stage: 'interested', on: today });
    const due = await call<{ items: { id: string }[] }>(page.request, 'get', `/leads?input=${enc({ filter: { followUpBy: today } })}`); say(`${end}, moved back, among those due`, due.items.some((x) => x.id === id)); expect(due.items.some((x) => x.id === id)).toBe(true);
    // Lost again and given a day while lost: that day is kept as it comes back.
    await call(page.request, 'post', `/leads/${id}/stage`, { id, stage: end, ...(end === 'lost' ? { lostReasonId: reason } : {}) }); expect((await row(id)).on).toBe(null); await call(page.request, 'get', `/leads/${id}?input=${enc({ id })}`);
    say('a day set while ended', await send(page, 'patch', `/leads/${id}`, { id, followUpOn: SOON })); await open(page, id); await move('Contacted'); await expect(page.getByText(/^Moved to Contacted/).first()).toBeAttached(); say('said with a day kept', await page.getByText(/^Moved to Contacted/).first().textContent()); expect(await row(id)).toMatchObject({ stage: 'contacted', on: SOON });
  }
  const id = await lead(page, 'Esha'); say('a new lead', await row(id)); await sql('update radcore.leads set follow_up_on = null where id = $1', [id]); await open(page, id); await move('Contacted'); await move('Interested'); expect(await row(id)).toMatchObject({ stage: 'interested', on: null });
  await call(page.request, 'post', `/leads/${id}/stage`, { id, stage: 'lost', lostReasonId: reason }); await call(page.request, 'post', `/leads/${id}/stage`, { id, stage: 'converted' }); expect(await row(id)).toMatchObject({ stage: 'converted', on: null });
  // And from the board, with the keyboard.
  await page.goto('/crm/board'); await page.getByRole('region', { name: 'Converted', exact: true }).getByRole('button', { name: `Move to… Esha ${u}` }).press('Enter'); await page.getByRole('menuitem', { name: 'Move to Contacted' }).press('Enter'); await expect(page.getByRole('region', { name: 'Contacted', exact: true }).getByRole('link', { name: `Esha ${u}`, exact: true })).toBeVisible(); expect(await row(id)).toMatchObject({ stage: 'contacted', on: today });
});
test('1135 a walk-in with a past follow-up day: told why, and saved once put right', async ({ page, baseURL }) => {
  await as(page, baseURL!, 'sales'); const number = phone(); await page.goto('/crm/walk-in'); const f = main(page), on = f.getByLabel('Follow up on'); await f.getByLabel(/^(Phone|Mobile)/).first().fill(number); await f.getByLabel(/^Name/).first().fill(`Farah ${u}`); say('walk-in, earliest day offered', await on.getAttribute('min')); await on.fill(PAST);
  const save = f.getByRole('button', { name: 'Save the visit' }), made = async () => sql('select id, follow_up_on::text as on from radcore.leads where name = $1', [`Farah ${u}`]);
  await save.click(); await expect(f.getByText(WORDS).first()).toBeVisible(); await page.waitForTimeout(1500); say('walk-in, past day', { at: new URL(page.url()).pathname, said: await f.getByText(WORDS).allInnerTexts(), leads: await made() }); expect(await made()).toHaveLength(0); await expect(on).toHaveValue(PAST);
  await on.fill(SOON); await save.click(); await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/); const all = await made(); expect(all).toHaveLength(1); expect(all[0]!['on']).toBe(SOON);
});
