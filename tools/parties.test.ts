// RAD-90 (M2-11): parties on a real PostgreSQL as the runtime login. Customers, dealers, franchisees and suppliers in
// one master; GSTIN, PAN, composition and state kept consistent in the service and in the database; credit terms set
// only through their own route, with parties:manage; personal fields masked without pii:read over the real routes,
// and a look logged with it (RAD-40); and a party switched off, never deleted. Every name and GSTIN is the test's own.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { addParty, changeParty, getPartyById, listPartiesPage, setCreditTerms } from '@radcore/lib-accounts';
import { getParty, updateParty } from '@radcore/lib-accounts/contract';
import { gstinCheckChar, maskOutput, moneyString, piiPlan, requestFor, sightOf } from '@radcore/lib-common';
import { AppError, loadConfig, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PERMISSIONS, SECOND_FACTOR_KEYS } from '../packages/lib-platform/src/permissions.ts';
import { createApp, listen } from '../apps/api/src/app.ts';
import accounts from '../apps/api/src/routes/accounts.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const write = { readOnly: false, isolation: 'read committed' } as const;
const AS: Principal = { kind: 'system', name: 'test', permissions: ['parties:manage'] };
const NO_MANAGE: Principal = { kind: 'system', name: 'test', permissions: [] };
const letters = (n: number) => [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
/** A valid GSTIN of its own, in Karnataka (29): a fresh PAN with a company's 4th letter, and its check character. */
const gstin = () => {
  const first14 = `29${letters(3)}C${letters(1)}${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}${letters(1)}1Z`;
  return first14 + gstinCheckChar(first14);
};
const fields = (o: Record<string, unknown> = {}) => ({
  name: `Test party ${letters(8)}`, kinds: ['customer'] as ('customer' | 'dealer' | 'franchisee' | 'supplier')[], gstin: null,
  pan: null, composition: false, stateCode: '29', phone: '98765 43210', email: 'Asha@Example.IN', addressLine1: 'Plot 4',
  addressLine2: null, city: 'Bengaluru', pincode: '560058', ...o,
});

// Sarthak (RAD-90): credit terms need the second factor (D-19); contact details have a key of their own, at all scope.
it('marks parties:manage as needing the second factor, and parties:contact as all-scope only without it', () => {
  expect([SECOND_FACTOR_KEYS.includes('parties:manage'), SECOND_FACTOR_KEYS.includes('parties:contact')]).toEqual([true, false]);
  // leads:contact (RAD-106) is all-only for the same reason; leads:unassigned (RAD-109), money_accounts:read (RAD-116),
  // payments:read (RAD-116), tds:read (RAD-158), receipts:print (RAD-120), books:lock and books:unlock (RAD-157), bank:read and bank:reconcile (RAD-159), reports:read (RAD-160), migration:write (RAD-162) sales:counter_credit (RAD-115) and the three integrations keys (RAD-196)
  // have no scope to give, nor gst:returns (RAD-154), the whole company's returns, nor gst:file (RAD-156), its filings.
  expect(PERMISSIONS.filter((p) => p.allOnly).map((p) => p.key)).toEqual(['integrations:read', 'integrations:retry', 'gst:returns', 'gst:file', 'parties:contact', 'suppliers:contact', 'money_accounts:read',
    'payments:read', 'tds:read', 'payments:approve', 'receipts:print', 'journal:approve', 'books:lock', 'books:unlock',
    'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'prices:approve', 'sales:counter_credit',
    'invoices:extend_due', 'integrations:manage', 'online_orders:review', 'payroll:approve', 'attendance:read', 'attendance:write', 'leave:approve',
    'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'jobs:reports', 'warranty_claims:write', 'units:register',
    'tasks:allocate']);
});

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the party tests must run, not skip');
});

describe.skipIf(!url)('parties', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const db = createDatabase(pool);
  const superPool = new pg.Pool({ connectionString: superUrl, max: 1 });
  afterAll(async () => { await Promise.all([pool.end(), superPool.end()]); });

  const run = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, write, AS, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const add = (o: Record<string, unknown> = {}) => run((ctx) => addParty(ctx, fields(o) as never));

  it('keeps one party per GSTIN, its phone as E.164 and its email in lower case', async () => {
    const g = gstin();
    const { id } = await add({ gstin: g, pan: g.slice(2, 12), kinds: ['dealer', 'supplier'] });
    expect(await run((ctx) => getPartyById(ctx, { id }))).toMatchObject({ gstin: g, kinds: ['dealer', 'supplier'],
      phone: '+919876543210', email: 'asha@example.in', stateCode: '29', creditDays: null, creditLimit: null, active: true });
    expect(await code(add({ gstin: g }))).toBe('gstin_taken');
  });

  it('checks the GSTIN, PAN, state and composition together when a party changes, and in the database', async () => {
    const g = gstin();
    const { id } = await add({ gstin: g });
    const change = (c: Record<string, unknown>) => code(run((ctx) => changeParty(ctx, { id, ...c })));
    expect(await Promise.all([change({ stateCode: '27' }), change({ pan: 'AAAPA1234A' }), change({ gstin: null, composition: true })]))
      .toEqual(['invalid_input', 'invalid_input', 'invalid_input']);
    expect(await change({ gstin: null, stateCode: '27' })).toBe('ok');
    expect(await code(add({ composition: true }))).toBe('invalid_input');
    const c = await superPool.connect();
    try {
      const refused = async (set: string) => {
        await c.query('begin');
        await c.query("set local app.principal = 'system:test'");
        const r = await c.query(`update radcore.parties set ${set} where id = $1`, [id]).then(() => 'ok', (e: { constraint?: string }) => e.constraint);
        await c.query('rollback');
        return r;
      };
      // One at a time on the one connection, each breaking only the rule it names (the auditor on #180).
      const got = [];
      for (const set of [`gstin = '${g}'`, 'composition = true', 'customer = false', "phone = '98765'"]) got.push(await refused(set));
      expect(got).toEqual(['ck_parties_state', 'ck_parties_composition', 'ck_parties_kinds', 'ck_parties_phone']);
    } finally {
      c.release();
    }
  });

  it('sets credit terms only through their own route, and keeps them out of a party create or change', async () => {
    const { id } = await add({ creditDays: 30, creditLimit: '50000.00' });
    expect(await run((ctx) => getPartyById(ctx, { id }))).toMatchObject({ creditDays: null, creditLimit: null });
    await run((ctx) => setCreditTerms(ctx, { id, creditDays: 30, creditLimit: moneyString().parse('50000.00'), reason: 'Agreed with the dealer' }));
    expect(await run((ctx) => getPartyById(ctx, { id }))).toMatchObject({ creditDays: 30, creditLimit: '50000.00' });
    expect(await code(run((ctx) => setCreditTerms(ctx, { id: randomUUID(), creditDays: null, creditLimit: null, reason: 'x' })))).toBe('not_found');
    // The service checks parties:manage itself, so a caller from another library can't set terms without it.
    expect(await code(runInTransaction(db, write, NO_MANAGE, randomUUID(), (ctx) =>
      setCreditTerms(ctx, { id, creditDays: 60, creditLimit: null, reason: 'x' })))).toBe('forbidden');
  });

  it('lists by name, found by a word of the name or the whole GSTIN, filtered by kind and active', async () => {
    const word = `Zq${letters(6)}`;
    const g = gstin();
    const a = await add({ name: `${word} Motors`, kinds: ['customer'] });
    const b = await add({ name: `${word} Spares`, kinds: ['supplier'], gstin: g });
    const find = async (filter: Record<string, unknown>) =>
      (await run((ctx) => listPartiesPage(ctx, { filter, limit: 10 }))).items.map((p) => p.id);
    expect(await find({ search: word })).toEqual([a.id, b.id]);
    expect(await find({ search: g.toLowerCase() })).toEqual([b.id]);
    expect(await find({ search: word, kind: 'supplier' })).toEqual([b.id]);
    await run((ctx) => changeParty(ctx, { id: a.id, active: false }));
    expect(await find({ search: word, active: true })).toEqual([b.id]);
    expect(await pool.query('delete from radcore.parties where id = $1', [a.id]).then(() => 'ok', (e: { code?: string }) => e.code)).toBe('42501');
  });

  it('puts the name typed exactly first, then names that start with it, then the rest, across pages (RAD-278 D-049)', async () => {
    const word = `Zr${letters(6)}`;
    const [inside, starts, exact] = [await add({ name: `A ${word} stores` }), await add({ name: `${word} Motors` }), await add({ name: word })];
    const walked: string[] = [];
    for (let next: string | undefined; ;) {
      const page = await run((ctx) => listPartiesPage(ctx, { filter: { search: word.toLowerCase() }, limit: 1, ...(next === undefined ? {} : { after: next }) }));
      walked.push(...page.items.map((p) => p.id));
      if (page.next === null) break;
      next = page.next;
    }
    expect(walked).toEqual([exact.id, starts.id, inside.id]);
  });

  // RAD-131: the sales screens' pickers offer every party a sale may name, a dealer's or franchisee's too, from the same
  // kinds lib-sales' sellingTo accepts (SELLS_TO_KINDS); a party that only supplies us isn't one.
  it('lists the parties a sale may name (sellsTo): customers, dealers and franchisees, never a supplier only', async () => {
    const word = `Zs${letters(6)}`;
    const made = [];
    for (const kinds of [['customer'], ['dealer'], ['franchisee'], ['supplier'], ['supplier', 'dealer']]) {
      made.push((await add({ name: `${word} ${kinds.join(' ')}`, kinds })).id);
    }
    const found = (await run((ctx) => listPartiesPage(ctx, { filter: { search: word, sellsTo: true }, limit: 10 }))).items.map((p) => p.id);
    expect(found.toSorted()).toEqual([made[0], made[1], made[2], made[4]].toSorted());
    // The Counter customer is a customer, but not one to pick: ordinary quotes and orders refuse it (RAD-115).
    const counter = async (filter: Record<string, unknown>) => (await run((ctx) => listPartiesPage(ctx, { filter: { search: 'Counter customer',
      ...filter }, limit: 50 }))).items.filter((p) => p.name === 'Counter customer').length;
    expect([await counter({ kind: 'customer' }), await counter({ sellsTo: true })]).toEqual([1, 0]);
  });

  // RAD-136: the purchasing screens' supplier picker offers every party a purchase may name (BUYS_FROM_KINDS), a dealer
  // who also supplies us too; a party we only sell to isn't one, nor the Counter customer.
  it('lists the parties a purchase may name (buysFrom): suppliers, a dealer who supplies too, never a customer only', async () => {
    const word = `Zb${letters(6)}`;
    const made = [];
    for (const kinds of [['customer'], ['dealer'], ['supplier'], ['supplier', 'dealer']]) {
      made.push((await add({ name: `${word} ${kinds.join(' ')}`, kinds })).id);
    }
    const found = (await run((ctx) => listPartiesPage(ctx, { filter: { search: word, buysFrom: true }, limit: 10 }))).items.map((p) => p.id);
    expect(found.toSorted()).toEqual([made[2], made[3]].toSorted());
    const counter = (await run((ctx) => listPartiesPage(ctx, { filter: { search: 'Counter customer', buysFrom: true }, limit: 50 }))).items;
    expect(counter.filter((p) => p.name === 'Counter customer')).toEqual([]);
  });

  // The counter picks the customer a quick bill's buyer already is (the architect on #318): by phone, exactly, for
  // someone who sees phones (RAD-103's rule), else refused, naming parties:contact.
  it('finds every party with a phone for someone who sees phones, and refuses the filter to anyone else', async () => {
    const phone = `98${String(randomBytes(4).readUInt32BE() % 100_000_000).padStart(8, '0')}`;
    const [a, b] = [await add({ name: `Phone A ${letters(4)}`, phone }), await add({ name: `Phone B ${letters(4)}`, phone })];
    const as = (permissions: string[]): Principal => ({ kind: 'user', userId: randomUUID(), permissions: ['parties:read', ...permissions] });
    const find = (p: Principal) => runInTransaction(db, write, p, randomUUID(), (ctx) => listPartiesPage(ctx, { filter: { phone: `+91 ${phone}` }, limit: 10 }));
    expect((await find(as(['parties:contact']))).items.map((p) => p.id).toSorted()).toEqual([a.id, b.id].toSorted());
    expect(await code(find(as([])))).toBe('forbidden');
  });

  // D-110: customers' and suppliers' contact details each have a key; a party who is both shows to either.
  it('refuses a change of types that would newly show the person the contacts (D-110)', async () => {
    const as = (keys: string[], id: string, change: object) => runInTransaction(db, write, { kind: 'user', userId: randomUUID(),
      permissions: ['parties:read', 'parties:write', ...keys] }, randomUUID(), (ctx) => changeParty(ctx, { id, ...change } as never));
    const { id } = await add({ kinds: ['customer'] });
    const accounts = ['suppliers:contact'];
    expect(await code(as(accounts, id, { kinds: ['customer', 'supplier'] }))).toBe('contacts_hidden');
    expect(await code(as(accounts, id, { kinds: ['supplier'] }))).toBe('contacts_hidden');
    expect(await code(as(accounts, id, { kinds: ['customer'], city: 'Pune' }))).toBe('ok');
    // Sales sees this customer's contacts already, so they may add the type; Accounts then see them, as for any "both".
    expect(await code(as(['parties:contact'], id, { kinds: ['customer', 'supplier'] }))).toBe('ok');
    expect(await code(as(accounts, id, { kinds: ['supplier'] }))).toBe('ok');
  });
  // A hand-made PATCH has no Sec-Fetch-Site: the refusal is by keys, not by what the request would be shown.
  it('refuses the same change over the real route without Sec-Fetch-Site, both ways round (D-110)', async () => {
    const cfg = loadConfig(testSettings(), 'api');
    for (const [key, has, adds] of [['suppliers:contact', 'customer', 'supplier'], ['parties:contact', 'supplier', 'customer']] as const) {
      const { id } = await add({ kinds: [has] });
      const user: Principal = { kind: 'user', userId: randomUUID(), permissions: ['parties:read', 'parties:write', key] };
      const server = await listen(createApp(cfg, { info: vi.fn(), error: vi.fn() }, { db, authenticate: async () => user, routes: accounts }), 0, '127.0.0.1');
      try {
        const sent = requestFor(updateParty, { id, kinds: [has, adds] });
        const res = await fetch(`http://127.0.0.1:${server.port}${sent.path}`, { method: sent.method, body: sent.body ?? null,
          headers: { 'content-type': 'application/json', origin: cfg.publicOrigin, 'idempotency-key': randomUUID() } });
        expect([res.status, ((await res.json()) as { code?: string }).code]).toEqual([422, 'contacts_hidden']);
      } finally {
        await server.stop();
      }
    }
  });

  it('finds by phone only the parties of the kinds whose phones this person sees', async () => {
    const phone = `97${String(randomBytes(4).readUInt32BE() % 100_000_000).padStart(8, '0')}`;
    const customer = await add({ name: `Kind C ${letters(4)}`, phone, kinds: ['customer'] });
    const supplier = await add({ name: `Kind S ${letters(4)}`, phone, kinds: ['supplier'] });
    const both = await add({ name: `Kind B ${letters(4)}`, phone, kinds: ['customer', 'supplier'] });
    const find = async (key: string) => (await runInTransaction(db, write, { kind: 'user', userId: randomUUID(), permissions: ['parties:read', key] },
      randomUUID(), (ctx) => listPartiesPage(ctx, { filter: { phone }, limit: 10 }))).items.map((p) => p.id).toSorted();
    expect(await find('parties:contact')).toEqual([customer.id, both.id].toSorted());
    expect(await find('suppliers:contact')).toEqual([supplier.id, both.id].toSorted());
    const seen = (key: string, party: object) => maskOutput(piiPlan(getParty.output)!, party, sightOf([key])).value as { phone: unknown };
    for (const [key, party, shown] of [['parties:contact', customer, true], ['parties:contact', supplier, false], ['suppliers:contact', supplier, true],
      ['suppliers:contact', customer, false], ['parties:contact', both, true], ['suppliers:contact', both, true]] as const) {
      // add() answers the id alone: the mask reads the party's kinds, so read it whole.
      const whole = await run((ctx) => getPartyById(ctx, party));
      expect([key, party.id, typeof seen(key, whole).phone === 'string']).toEqual([key, party.id, shown]);
    }
  });

  it('masks a party’s phone, email and address without pii:read or parties:contact over the real route, and logs a look with either', async () => {
    const { id } = await add();
    const user = (permissions: string[]): Principal => ({ kind: 'user', userId: randomUUID(), permissions: ['parties:read', ...permissions] });
    const cfg = loadConfig(testSettings(), 'api');
    const fetchAs = async (p: Principal) => {
      const server = await listen(createApp(cfg, { info: vi.fn(), error: vi.fn() }, { db, authenticate: async () => p, routes: accounts }), 0, '127.0.0.1');
      try {
        const sent = requestFor(getParty, { id });
        return await (await fetch(`http://127.0.0.1:${server.port}${sent.path}`, { headers: { origin: cfg.publicOrigin, 'sec-fetch-site': 'same-origin' } })).json() as Record<string, unknown>;
      } finally {
        await server.stop();
      }
    };
    const looks = async () => (await superPool.query("select 1 from radcore.access_log where record_table = 'parties' and record_id = $1", [id])).rows.length;
    const hidden = await fetchAs(user([]));
    expect([hidden['phone'], hidden['email'], hidden['city'], hidden['name']])
      .toEqual([{ masked: '••••••3210' }, { masked: '••••••' }, { masked: '••••••' }, expect.stringContaining('Test party')]);
    expect(await looks()).toBe(0);
    const shown = await fetchAs(user(['pii:read']));
    expect([shown['phone'], shown['email']]).toEqual(['+919876543210', 'asha@example.in']);
    expect(await looks()).toBe(1);
    // parties:contact shows a party's contact details without pii:read (the record's seenWith key), and logs a look too.
    const contact = await fetchAs(user(['parties:contact']));
    expect([contact['phone'], contact['email'], contact['city']]).toEqual(['+919876543210', 'asha@example.in', expect.any(String)]);
    expect(await looks()).toBe(2);
  });

  // Every allOnly key, so a new one fails here until the database's CHECKs name it too (auditor-2 on #180).
  it.each(PERMISSIONS.filter((p) => p.allOnly).map((p) => p.key))(
    'refuses an own-scope grant of %s in the database, which unmasks by key, not scope', async (key) => {
    const c = await superPool.connect();
    try {
      const grant = async (table: string, scope: string) => {
        await c.query('begin');
        await c.query("set local app.principal = 'system:test'");
        const r = await c.query(`insert into radcore.${table} (role, permission, scope) values ('technician', $1, $2)`, [key, scope])
          .then(() => 'ok', (e: { constraint?: string }) => e.constraint);
        await c.query('rollback');
        return r;
      };
      expect([await grant('role_grants', 'own'), await grant('role_templates', 'own'), await grant('role_grants', 'all')])
        .toEqual(['ck_role_grants_scope', 'ck_role_templates_scope', 'ok']);
    } finally {
      c.release();
    }
  });

  // RAD-278: the migration that made the approve keys all-only meets an own-scope row and deletes it, never widens it.
  it('drops an own-scope grant of an approve key when migrating, and keeps an all one', async () => {
    const migration = await readFile(new URL('../packages/db/migrations/0230_approve_keys_all_only.sql', import.meta.url), 'utf8');
    const deletes = migration.split('--> statement-breakpoint').filter((s) => s.includes('DELETE FROM'));
    const c = await superPool.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      for (const table of ['role_grants', 'role_templates']) {
        // As before the migration: nothing stops an own row yet. Rolled back with the rest.
        await c.query(`alter table radcore.${table} drop constraint ck_${table}_scope`);
        await c.query(`delete from radcore.${table} where role = 'technician' and permission in ('payments:approve', 'journal:approve')`);
        await c.query(`insert into radcore.${table} (role, permission, scope) values ('technician', 'payments:approve', 'own'), ('technician', 'journal:approve', 'all')`);
      }
      for (const statement of deletes) await c.query(statement);
      for (const table of ['role_grants', 'role_templates']) {
        const { rows } = await c.query(`select permission from radcore.${table} where role = 'technician' and permission in ('payments:approve', 'journal:approve')`);
        expect(rows).toEqual([{ permission: 'journal:approve' }]);
      }
      expect(deletes).toHaveLength(2);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });
});
