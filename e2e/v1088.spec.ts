// Test round only, never merged (radcore-erp#1088): who may give and take which role (docs/decisions.md, 31 Dec; ADR-001 §6a). Made-up people.
import { randomUUID } from 'node:crypto';
import { request, type APIRequestContext, type Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { btn, enc, main, sql } from './o3.ts';
import { apiSignIn, builtInRoles, changePerson, seedPerson, seedRole, type Person } from './people.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 240_000 });
const u = randomUUID().slice(0, 5).toUpperCase(), letters = [...u].map((c) => String.fromCharCode(97 + (c.charCodeAt(0) % 26))).join('');
const say = (what: string, v: unknown) => console.log(`O1088 ${what} => ${JSON.stringify(v)}`);
const person = (role: string, tag: string) => seedPerson(role, { name: `G ${tag} ${u}` });
const state = async (id: string) => { const [x] = await sql('select role, status from radcore.users where id = $1', [id]); return `${String(x!['role'])} ${String(x!['status'])}`; };
/** What the server answers: 'ok', or the refusal's code. */
async function ask(r: APIRequestContext, method: 'post' | 'put', path: string, data: object): Promise<string> {
  const res = await r[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID() } }); if (res.status() === 200) return 'ok';
  const text = await res.text(); return /"code":"([a-z_]+)"/.exec(text)?.[1] ?? `${res.status()} ${text.slice(0, 200)}`;
}
const setRole = (r: APIRequestContext, id: string, role: string) => ask(r, 'put', `/admin/users/${id}/role`, { id, role, reason: 'E2E: role change' });
const off = (r: APIRequestContext, id: string) => ask(r, 'post', `/admin/users/${id}/deactivate`, { id, reason: 'E2E: left' }), on = (r: APIRequestContext, id: string) => ask(r, 'post', `/admin/users/${id}/reactivate`, { id, reason: 'E2E: back' });
const invite = (r: APIRequestContext, role: string) => ask(r, 'post', '/admin/users', { email: `g-${randomUUID().slice(0, 8)}@e2e.test`, displayName: `G invited ${u}`, role });
const alive = async (r: APIRequestContext) => (await r.get(`/api/admin/roles?input=${enc({})}`)).status();

const dlg = (page: Page) => page.getByRole('dialog');
const row = (page: Page, p: { name: string }) => main(page).locator('tbody tr').filter({ hasText: p.name });
/** People, signed in as `r`, showing only this run's. */
async function people(page: Page, r: APIRequestContext) { await changePerson(page, (await r.storageState()).cookies); await page.goto('/admin/users'); await find(page); }
async function find(page: Page) { const box = main(page).getByRole('searchbox').or(main(page).getByRole('textbox', { name: /^Search by name/ })).first(); await box.fill(u); await box.press('Enter'); await expect(main(page).locator('tbody tr').filter({ hasText: u }).first()).toBeVisible(); await expect(main(page).locator('tbody tr').filter({ hasNotText: u })).toHaveCount(0); }
async function act(page: Page, p: { name: string }, what: string) { await page.getByRole('button', { name: `Actions for ${p.name}`, exact: true }).click(); await page.getByRole('menuitem', { name: what, exact: true }).click(); await expect(dlg(page)).toBeVisible(); }
/** The roles a dialog offers, by name: those that can be chosen and those that can't. */
async function offered(page: Page) { const radios = dlg(page).getByRole('radio'); await expect(radios.first()).toBeVisible(); const all = await radios.evaluateAll((xs) => xs.map((x) => ({ key: (x as HTMLInputElement).value, off: (x as HTMLInputElement).disabled || x.getAttribute('aria-disabled') === 'true' }))); return { may: all.filter((x) => !x.off).map((x) => x.key).toSorted(), not: all.filter((x) => x.off).map((x) => x.key).toSorted() }; }
async function change(page: Page, p: { name: string }, role: string) { await act(page, p, 'Change role'); await dlg(page).locator(`input[type=radio][value="${role}"], [role=radio][value="${role}"]`).first().check(); await dlg(page).getByLabel('Reason').fill('E2E: role change'); await dlg(page).getByRole('button', { name: 'Change role' }).click(); }
async function reasoned(page: Page, p: { name: string }, what: string) { await act(page, p, what); await dlg(page).getByRole('textbox').fill('E2E: a reason'); await dlg(page).getByRole('button', { name: what, exact: true }).click(); }

test('1088-1 the owner invites, changes and switches off and on anyone, admins and owners too', async ({ page, baseURL }) => {
  const owner = await person('owner', 'owner'), adm = await person('admin', 'admin'), owner2 = await person('owner', 'second-owner'), roles = (await builtInRoles()).map((x) => x.key);
  const o = await apiSignIn(baseURL!, owner.email), a = await apiSignIn(baseURL!, adm.email); expect(await alive(a)).toBe(200);
  await people(page, o);
  // An invite as an admin, and its second link.
  await btn(page, 'Invite a person').click(); const inInvite = await offered(page); say('the owner may invite', inInvite); expect(inInvite.not).toEqual([]); for (const k of roles) expect(inInvite.may).toContain(k);
  const guest = { name: `G guest ${u}` }; await dlg(page).getByLabel('Email').fill(`guest-${u.toLowerCase()}@e2e.test`); await dlg(page).getByLabel('Name', { exact: true }).fill(guest.name); await dlg(page).locator('input[type=radio][value="admin"], [role=radio][value="admin"]').first().check(); await dlg(page).getByRole('button', { name: 'Send invite' }).click(); await expect(dlg(page)).toHaveCount(0);
  await expect(row(page, guest)).toContainText('Invited'); const [g] = await sql('select id from radcore.users where display_name = $1', [guest.name]), gid = String(g!['id']); expect(await state(gid)).toBe('admin invited');
  await act(page, guest, 'Send the invite again'); await dlg(page).getByRole('button', { name: 'Send the invite again' }).click(); await expect(dlg(page)).toHaveCount(0);
  await reasoned(page, guest, 'Deactivate'); await expect(row(page, guest)).toContainText('Deactivated'); await reasoned(page, guest, 'Reactivate'); await expect(row(page, guest)).toContainText('Invited'); expect(await state(gid)).toBe('admin invited');
  // An admin: switched off and on, made something else, and an admin again. Their session ends at once.
  await reasoned(page, adm, 'Deactivate'); await expect(row(page, adm)).toContainText('Deactivated'); expect(await alive(a)).toBe(401); await reasoned(page, adm, 'Reactivate'); await expect(row(page, adm)).toContainText('Active');
  await change(page, adm, 'counter'); await expect(dlg(page)).toHaveCount(0); expect(await state(adm.id)).toBe('counter active'); await change(page, adm, 'admin'); await expect(dlg(page)).toHaveCount(0); expect(await state(adm.id)).toBe('admin active');
  // Another owner, and then every role there is, to one person and away again.
  await change(page, owner2, 'admin'); await expect(dlg(page)).toHaveCount(0); expect(await state(owner2.id)).toBe('admin active'); expect(await setRole(o, owner2.id, 'owner')).toBe('ok'); expect([await off(o, owner2.id), await on(o, owner2.id)]).toEqual(['ok', 'ok']);
  const any = await person('counter', 'any'); for (const k of [...roles, 'counter']) { expect(await setRole(o, any.id, k), k).toBe('ok'); expect(await state(any.id)).toBe(`${k} active`); }
  // Never their own.
  const mine = row(page, { name: `${owner.name} (you)` }); await expect(mine).toHaveCount(1); await expect(mine.getByRole('button')).toHaveCount(0); expect([await setRole(o, owner.id, 'admin'), await setRole(o, owner.id, 'counter'), await off(o, owner.id)]).toEqual(['own_account', 'own_account', 'own_account']); expect(await state(owner.id)).toBe('owner active');
  await o.dispose(); await a.dispose();
});

test('1088-2 an admin as before: gives and takes any role, the admin role too, never their own', async ({ page, baseURL }) => {
  const adm = await person('admin', 'doer'), other = await person('admin', 'other-admin'), own = await person('owner', 'an-owner'), staff = await person('counter', 'staff'); const a = await apiSignIn(baseURL!, adm.email);
  await people(page, a); await btn(page, 'Invite a person').click(); const may = await offered(page); say('an admin may invite', may); expect(may.not).toEqual([]); await dlg(page).getByRole('button', { name: 'Cancel' }).click(); await expect(dlg(page)).toHaveCount(0);
  await change(page, staff, 'admin'); await expect(dlg(page)).toHaveCount(0); expect(await state(staff.id)).toBe('admin active'); await change(page, staff, 'counter'); await expect(dlg(page)).toHaveCount(0); expect(await state(staff.id)).toBe('counter active');
  expect([await off(a, other.id), await on(a, other.id), await setRole(a, other.id, 'counter'), await invite(a, 'admin'), await invite(a, 'owner'), await off(a, own.id), await on(a, own.id)]).toEqual(Array(7).fill('ok'));
  await expect(row(page, { name: `${adm.name} (you)` }).getByRole('button')).toHaveCount(0); expect([await setRole(a, adm.id, 'owner'), await off(a, adm.id)]).toEqual(['own_account', 'own_account']); await a.dispose();
});

test('1088-3 someone else with the owner’s very permissions still can’t touch owners or admins; one with few gives only what they hold', async ({ page, baseURL }) => {
  const keys = (await sql("select permission from radcore.role_grants where role = 'owner'")).map((x) => String(x['permission'])), copy = `t_copy_${letters}`, few = `t_few_${letters}`, low = `t_low_${letters}`;
  await seedRole(copy, `E2E copy ${u}`, keys); await seedRole(few, `E2E few ${u}`, ['session:read', 'users:read', 'users:write', 'roles:read']); await seedRole(low, `E2E low ${u}`, ['session:read']);
  const c = await person(copy, 'copy'), f = await person(few, 'few'), own = await person('owner', 'kept-owner'), adm = await person('admin', 'kept-admin'), plain = await person(low, 'plain');
  const r = await apiSignIn(baseURL!, c.email); await people(page, r); await act(page, plain, 'Change role'); const may = await offered(page); say('a copy of the owner may give', may); expect(may.not).toEqual(expect.arrayContaining(['admin', 'owner'])); expect(may.may).toContain(low); await dlg(page).getByRole('button', { name: 'Cancel' }).click(); await expect(dlg(page)).toHaveCount(0);
  const refused = []; for (const k of ['admin', 'owner']) refused.push(await setRole(r, plain.id, k), await invite(r, k)); for (const p of [own, adm]) refused.push(await setRole(r, p.id, low), await off(r, p.id)); expect(refused).toEqual(Array(8).fill('role_not_grantable'));
  // Nor switch one back on, nor send an admin's invite again; the owner may do both.
  const ow = await apiSignIn(baseURL!, (await person('owner', 'helper')).email), offAdm = await person('admin', 'switched-off'), gmail = `later-${u.toLowerCase()}@e2e.test`; expect(await off(ow, offAdm.id)).toBe('ok'); expect(await ask(ow, 'post', '/admin/users', { email: gmail, displayName: `G later ${u}`, role: 'admin' })).toBe('ok'); const later = String((await sql('select id from radcore.users where display_name = $1', [`G later ${u}`]))[0]!['id']);
  expect([await on(r, offAdm.id), await ask(r, 'post', `/admin/users/${later}/invite`, { id: later }), await off(r, later)]).toEqual(Array(3).fill('role_not_grantable')); expect(await state(offAdm.id)).toBe('admin disabled'); expect(await ask(ow, 'post', `/admin/users/${later}/invite`, { id: later })).toBe('ok'); await ow.dispose(); expect([await state(own.id), await state(adm.id), await state(plain.id)]).toEqual(['owner active', 'admin active', `${low} active`]);
  await r.dispose(); const r2 = await apiSignIn(baseURL!, f.email); await people(page, r2); await act(page, plain, 'Change role'); const fewMay = await offered(page); say('one with few keys may give', fewMay); expect(fewMay.may).toEqual(expect.arrayContaining([few, low])); expect(fewMay.not).toEqual(expect.arrayContaining(['admin', 'owner', copy])); await r2.dispose();
});

test('1088-5 who may not: every other built-in role, and nobody signed in; an owner made something else loses it at once', async ({ baseURL }) => {
  test.setTimeout(480_000);
  const own = await person('owner', 'target-owner'), adm = await person('admin', 'target-admin'), plain = await person('counter', 'target-plain'), before = [await state(own.id), await state(adm.id), await state(plain.id)];
  const tries = async (r: APIRequestContext, self?: Person) => [await setRole(r, plain.id, 'owner'), await setRole(r, plain.id, 'admin'), await setRole(r, own.id, 'counter'), await setRole(r, adm.id, 'counter'), await off(r, own.id), await off(r, adm.id), await invite(r, 'owner'), await invite(r, 'admin'), ...(self === undefined ? [] : [await setRole(r, self.id, 'owner'), await setRole(r, self.id, 'admin')])];
  for (const k of (await builtInRoles()).map((x) => x.key).filter((x) => x !== 'owner' && x !== 'admin')) {
    const who = await person(k, `try-${k.replaceAll('_', '-')}`), r = await apiSignIn(baseURL!, who.email), got = await tries(r, who); say(`${k} is told`, [...new Set(got)]); expect(got, k).not.toContain('ok'); expect(await state(who.id)).toBe(`${k} active`); await r.dispose();
  }
  const nobody = await request.newContext({ baseURL: baseURL!, extraHTTPHeaders: { origin: new URL(baseURL!).origin }, storageState: { cookies: [], origins: [] } }), out = await tries(nobody); say('signed out', [...new Set(out)]); expect(out).not.toContain('ok'); await nobody.dispose();
  expect([await state(own.id), await state(adm.id), await state(plain.id)]).toEqual(before);
  // An owner made a counter by another: their open session can do nothing more, and nor can the next one.
  const o = await apiSignIn(baseURL!, (await person('owner', 'changer')).email), was = await person('owner', 'was-owner'), w = await apiSignIn(baseURL!, was.email); expect(await setRole(w, plain.id, 'sales')).toBe('ok'); expect(await setRole(o, was.id, 'counter')).toBe('ok');
  const old = await tries(w, was); say('the old session', [...new Set(old)]); expect(old).not.toContain('ok'); expect(await state(was.id)).toBe('counter active'); const again = await apiSignIn(baseURL!, was.email), after = await tries(again, was); expect(after).not.toContain('ok');
  // What a role contains is still under the old rule: the owner adds no key they lack to one, and changes neither their own role nor admin's.
  const low = `t_held_${letters}`; await seedRole(low, `E2E held ${u}`, ['session:read']); const mx = async () => (await (await o.get(`/api/admin/permissions?input=${enc({})}`)).json()) as { version: string; roles: { key: string; grants: string[] }[] };
  const m = await mx(), of = (k: string) => m.roles.find((x) => x.key === k)!.grants, lacked = of('counter').find((k) => !of('owner').includes(k))!; say('a key the owner lacks', lacked); expect(lacked).toBeTruthy();
  const grant = async (key: string, grants: string[]) => ask(o, 'put', `/admin/roles/${key}/permissions`, { key, grants: grants.toSorted(), version: (await mx()).version, reason: 'E2E: more keys' });
  expect([await grant(low, ['session:read', lacked]), await grant('owner', [...of('owner'), lacked]), await grant('admin', of('admin').filter((k) => k !== 'users:write'))]).toEqual(['permission_not_held', 'role_not_editable', 'role_not_editable']);
  await o.dispose(); await w.dispose(); await again.dispose();
});

test.describe('refused on the page', () => {
  test.use({ expectedStatuses: [403, 409, 422] });
  test('1088-4 the refusals say why; there is always one active admin, for the owner too', async ({ page, baseURL }) => {
    page.on('dialog', (d) => { say('asked before leaving', d.message()); void d.accept(); });
    const few = `t_say_${letters}`; await seedRole(few, `E2E say ${u}`, ['session:read', 'users:read', 'users:write', 'roles:read']);
    const f = await person(few, 'refused'), own = await person('owner', 'say-owner'), owner = await person('owner', 'last-owner'), last = await person('admin', 'last-admin'), next = await person('counter', 'next-admin');
    const r = await apiSignIn(baseURL!, f.email), o = await apiSignIn(baseURL!, owner.email); expect(await invite(o, 'admin')).toBe('ok');
    await people(page, r); await reasoned(page, own, 'Deactivate'); const why = dlg(page).getByRole('alert').filter({ hasText: /\S/ }).first(); await expect(why).toBeVisible(); say('a refused person is told', await why.innerText()); await expect(why).toContainText('Ask the owner or an admin'); expect(await state(own.id)).toBe('owner active');
    // Every other admin is switched off for a moment: an invited one doesn't count.
    const others = (await sql("update radcore.users set status = 'disabled' where role = 'admin' and status = 'active' and id <> $1 returning id", [last.id])).map((x) => String(x['id'])); say('other admins set aside', others.length);
    try {
      await people(page, o); await reasoned(page, last, 'Deactivate'); await expect(dlg(page).getByRole('alert').filter({ hasText: 'RadCore needs at least one active admin' })).toBeVisible(); await dlg(page).getByRole('button', { name: /keep|cancel/i }).first().click(); await expect(dlg(page)).toHaveCount(0);
      await change(page, last, 'counter'); await expect(dlg(page).getByRole('alert').filter({ hasText: 'RadCore needs at least one active admin' })).toBeVisible(); await dlg(page).getByRole('button', { name: 'Cancel' }).click(); await expect(dlg(page)).toHaveCount(0); expect(await state(last.id)).toBe('admin active');
      await change(page, next, 'admin'); await expect(dlg(page)).toHaveCount(0); await change(page, last, 'counter'); await expect(dlg(page)).toHaveCount(0); expect([await state(next.id), await state(last.id)]).toEqual(['admin active', 'counter active']);
    } finally { await sql("update radcore.users set status = 'active' where id = any($1)", [others]); }
    // D-004: what the Owner role says of itself; and the owner's role page still keeps to what the owner holds.
    await page.goto('/admin/roles'); const line = main(page).locator('tbody tr').filter({ has: page.getByRole('link', { name: 'Owner', exact: true }) }); say('the Owner role says', await line.innerText()); await expect(line).toContainText('changes anyone’s role'); await expect(line).not.toContainText('manages no users');
    await r.dispose(); await o.dispose();
  });
});
export type { Person };
