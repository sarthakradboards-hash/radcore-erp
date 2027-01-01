// Test round only, never merged (radcore-erp#1146): one person locks and unlocks a month (D-104). Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { formatDate, indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { btn, call, enc, main, narrow, sql, today } from './o3.ts';
import { apiSignIn, builtInRoles, changePerson, seedPerson } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] }, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 300_000 });
const u = randomUUID().slice(0, 5).toUpperCase(), say = (what: string, v: unknown) => console.log(`O1146 ${what} => ${JSON.stringify(v)}`), ago = (n: number) => indiaDate(new Date(Date.now() - n * 86_400_000));
async function ask(r: APIRequestContext, method: 'get' | 'post', path: string, data: object = {}): Promise<string> {
  const res = method === 'get' ? await r.get(`/api${path}?input=${enc(data)}`) : await r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID() } }); if (res.status() === 200) return 'ok';
  const text = await res.text(); return /^\{"code":"([a-z_]+)"/.exec(text)?.[1] ?? `${res.status()} ${text.slice(0, 160)}`;
}
type State = { lockedThrough: string | null }; const now = async (r: APIRequestContext) => (await call<State>(r, 'get', `/books/period?input=${enc({})}`)).lockedThrough;
const waiting = async () => Number((await sql(`select count(*)::int as n from radcore.period_unlock_requests where applied_at is null`))[0]!['n']);

test('1146 the lock moves forward and back once confirmed, by one person; a stale page and everyone else are refused', async ({ page, baseURL }) => {
  const api: Record<string, APIRequestContext> = {}; for (const k of (await builtInRoles()).map((x) => x.key)) api[k] = await apiSignIn(baseURL!, (await seedPerson(k, { name: `T ${k.replaceAll('_', '-')} ${u}` })).email);
  const c = api['accounts']!, o = api['owner']!, a = api['admin']!, enter = async (r: APIRequestContext) => changePerson(page, (await r.storageState()).cookies), d = page.getByRole('dialog'), first = await now(c), open = await waiting(), [L0, L1, L2] = [ago(40), ago(20), ago(10)] as const; say('the lock at the start', first); await openYearFor(L0); await openYearFor(today); page.on('dialog', (x) => { void x.accept(); });
  const customer = (await call<{ id: string }>(a, 'post', '/parties', { name: `T customer ${u}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id, bank = (await call<{ items: { id: string; cash: boolean }[] }>(a, 'get', `/money-accounts?input=${enc({})}`)).items.find((x) => !x.cash)!.id, post = (businessDate: string) => ask(a, 'post', '/payments', { kind: 'receipt', partyId: customer, businessDate, amount: '10.00', accountId: bank });
  const box = (title: string) => page.getByRole('region', { name: title }), LOCK = box('Lock the books forward').or(page.locator('section').filter({ has: page.getByRole('button', { name: 'Lock the books' }) })).first(), BACK = page.locator('section').filter({ has: page.getByRole('button', { name: 'Move it back' }) }).first(), facts = main(page).locator('dl.admin-facts dd').first();
  const go = async (where: typeof LOCK, through: string, press: string) => { await where.locator('input[type="date"]').fill(through); await where.getByLabel(/^Reason/).fill(`E2E: ${u}`); await where.getByRole('button', { name: press }).click(); };
  try {
    await enter(c); await page.goto('/accounts/period'); await expect(facts).toBeVisible(); await narrow(page); expect(await post(ago(15))).toBe('ok');
    // Forward: asked, kept as it was on going back, then locked.
    await go(LOCK, L1, 'Lock the books'); await expect(d).toContainText(`Lock the books through ${formatDate(L1)}?`); await expect(d).toContainText('Nothing dated on or before that day can be posted.'); await narrow(page); expect(await now(c)).toBe(first); await d.getByRole('button').filter({ hasNotText: 'Lock the books' }).first().click(); await expect(d).toHaveCount(0); expect(await now(c)).toBe(first); await expect(LOCK.locator('input[type="date"]')).toHaveValue(L1);
    await LOCK.getByRole('button', { name: 'Lock the books' }).click(); await d.getByRole('button', { name: 'Lock the books' }).click(); await expect(d).toHaveCount(0); await expect(facts).toHaveText(formatDate(L1)); await expect(LOCK.locator('input[type="date"]')).toHaveValue(''); expect([await now(c), await post(L1), await post(ago(25)), await post(ago(19))]).toEqual([L1, 'period_locked', 'period_locked', 'ok']);
    // The same day again, today, and nothing typed.
    await go(LOCK, L1, 'Lock the books'); await d.getByRole('button', { name: 'Lock the books' }).click(); await expect(d).toContainText('The books are already locked through that day.'); await page.reload(); await go(LOCK, today, 'Lock the books'); await d.getByRole('button', { name: 'Lock the books' }).click(); await expect(d.getByRole('alert')).toBeVisible(); say('today is refused', await d.getByRole('alert').allInnerTexts()); await page.reload(); await LOCK.getByRole('button', { name: 'Lock the books' }).click(); await expect(d).toHaveCount(0);
    // Back, by the same person, at once: nobody is asked, and the reason is kept.
    await page.reload(); await go(BACK, L0, 'Move it back'); await expect(d).toContainText(`Move the lock back to ${formatDate(L0)}?`); await expect(d).toContainText('Entries dated after that day can be posted and reversed again.'); await narrow(page); await d.getByRole('button', { name: 'Move it back' }).click(); await expect(d).toHaveCount(0); await expect(facts).toHaveText(formatDate(L0)); expect([await now(c), await post(ago(25)), await post(L0)]).toEqual([L0, 'ok', 'period_locked']); expect(await waiting()).toBe(open);
    const kept = await sql(`select through::text, lock_was::text, reason, applied_at is not null as applied, created_by from radcore.period_unlock_requests where reason = $1`, [`E2E: ${u}`]); say('what is kept', kept); expect(kept).toHaveLength(1); expect(kept[0]).toMatchObject({ through: L0, lock_was: L1, applied: true }); await page.goto('/accounts/period/approvals').catch(() => undefined); say('the approvals page', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 200));
    // An earlier day typed in the "lock" box says it moves back; it isn't taken for a lock.
    await page.goto('/accounts/period'); await go(LOCK, ago(50), 'Lock the books'); await expect(d).toContainText(`Move the lock back to ${formatDate(ago(50))}?`); await page.reload();
    // Someone else moved it while this page was open: refused, and nothing moves.
    await go(BACK, ago(60), 'Move it back'); await expect(d).toBeVisible(); expect(await ask(o, 'post', '/books/period/lock', { through: L2, was: L0, reason: 'E2E: the owner locks' }), 'the owner locks too').toBe('ok'); await d.getByRole('button', { name: 'Move it back' }).click(); await expect(d).toContainText('Someone else has moved the lock. Reload the page and check the date.'); await narrow(page); expect(await now(c)).toBe(L2);
    await enter(o); await page.goto('/accounts/period'); await expect(facts).toHaveText(formatDate(L2)); await expect(BACK).toBeVisible();
    const told: Record<string, string> = {}; for (const [k, r] of Object.entries(api)) told[k] = await ask(r, 'post', '/books/period/lock', { through: L1, was: '2020-01-01', reason: 'E2E: may I' }); say('who may move it (lock_moved is a yes)', told); for (const [k, v] of Object.entries(told)) expect(v, k).toBe(['accounts', 'admin', 'owner'].includes(k) ? 'lock_moved' : 'forbidden');
    const factor = await sql(`select key from radcore.roles where not second_factor_required and key in (select role from radcore.role_grants where permission = 'books:lock')`); expect(factor).toEqual([]); await enter(api['sales']!); await page.goto('/accounts/period'); await expect(btn(page, 'Lock the books')).toHaveCount(0); await expect(btn(page, 'Move it back')).toHaveCount(0);
  } finally { await sql(first === null ? 'update radcore.period_lock set through = null' : `update radcore.period_lock set through = '${first}'`, [], true).catch((e: unknown) => say('the lock was not put back', String(e))); for (const r of Object.values(api)) await r.dispose(); }
});
