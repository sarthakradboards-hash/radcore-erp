// RAD-30 part 2: the audit trail as the admin screen reads it, on a real PostgreSQL 16 as the app login. Changes are
// written the way the app writes them (a transaction with its principal), read back newest first in the order
// written, with each value on its side (new, old, or both), personal data as stored ("[redacted]"), and who did it
// named. The audit log is append-only, so its rows stay; each test reads only its own record or principal.
import { randomBytes, randomUUID } from 'node:crypto';
import { addDays } from '@radcore/lib-common';
import { type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { listAuditedTablesList, listAuditTrailPage } from '../packages/lib-platform/src/audit-trail.ts';

const url = process.env['TEST_DATABASE_URL'];

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the audit-trail tests must run, not skip');
});

describe.skipIf(!url)('listAuditTrail and listAuditedTables', () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const db = createDatabase(pool);
  afterAll(async () => { await pool.end(); });
  const admin: Principal = { kind: 'user', userId: randomUUID(), permissions: ['audit:read'] };
  const read = { readOnly: true, isolation: 'read committed' } as const;
  // The rows carry the database's time (now()), so the range is the database's India day, a day either side.
  const range = { from: '', to: '' };
  beforeAll(async () => {
    const { rows } = await pool.query<{ day: string }>("select to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as day");
    const day = rows[0]?.day ?? '';
    Object.assign(range, { from: addDays(day, -1), to: addDays(day, 1) });
  });

  // Statements in one transaction as `principal`, the way the app's request context sets it.
  async function as(principal: string, statements: [string, unknown[]][]) {
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', $1, true)", [principal]);
      const out = [];
      for (const [text, params] of statements) out.push((await c.query(text, params)).rows);
      await c.query('commit');
      return out;
    } finally {
      c.release();
    }
  }
  type Filter = { tableName?: string; recordId?: string; principal?: string; op?: 'insert' | 'update' | 'delete' };
  const list = (filter: Filter, limit = 50, after?: string) => runInTransaction(db, read, admin, randomUUID(), (ctx) =>
    listAuditTrailPage(ctx, { filter: { occurred: range, ...filter }, limit, ...(after === undefined ? {} : { after }) }));
  const settingKey = () => `ops.audit_${randomBytes(6).toString('hex')}`;

  // RAD-277: names and numbers only for who may open that kind, in one read for the page whatever its length.
  it('names each record for a viewer who may read its kind, and only its kind for one who may not', async () => {
    const name = `Audit names ${randomBytes(4).toString('hex')}`;
    const [[category]] = await as('system:test', [['insert into radcore.item_categories (name) values ($1) returning id', [name]]]) as [[{ id: string }]];
    const listAs = (permissions: string[], limit: number) => runInTransaction(db, read, { ...admin, permissions }, randomUUID(), (ctx) =>
      listAuditTrailPage(ctx, { filter: { occurred: range, tableName: 'items' }, limit }));
    const skus = [randomUUID(), randomUUID(), randomUUID()].map((s) => `AN-${s.slice(0, 8)}`);
    // Made by a person, so the one-row page reads users' names too: a long page may hold other tests' people.
    await as(`user:${randomUUID()}`, skus.map((sku): [string, unknown[]] => [`insert into radcore.items (sku, name, category_id, hsn, unit)
      values ($1, $1, $2, '87116020', 'NOS')`, [sku, category?.id]]));
    const named = (await listAs(['audit:read', 'items:read'], 3)).items[0];
    expect(named?.refs[named.recordId]).toEqual({ table: 'items', label: expect.stringMatching(/^AN-/) as string });
    expect(named?.refs[category?.id ?? '']).toEqual({ table: 'item_categories', label: name });
    const unnamed = (await listAs(['audit:read'], 3)).items[0];
    expect(unnamed?.refs[unnamed.recordId]).toEqual({ table: 'items', label: null });
    expect(JSON.stringify(unnamed?.refs)).not.toContain(name);
    const spy = vi.spyOn(pg.Client.prototype, 'query');
    const queries = async (limit: number) => { spy.mockClear(); await listAs(['audit:read', 'items:read'], limit); return spy.mock.calls.length; };
    const one = await queries(1);
    expect(await queries(50)).toBe(one);
    spy.mockRestore();
  });

  it('names a role\'s rows by the role and the permission as the Roles screen says them', async () => {
    const key = `audit_${randomBytes(8).toString('hex').replace(/\d/g, 'z')}`;
    await as('system:test', [["insert into radcore.roles (key, name, description) values ($1, 'Audit head', 'x')", [key]],
      ["insert into radcore.role_grants (role, permission, scope) values ($1, 'audit:read', 'all')", [key]]]);
    const rows = (await runInTransaction(db, read, admin, randomUUID(), (ctx) =>
      listAuditTrailPage(ctx, { filter: { occurred: range, recordId: `${key},audit:read` }, limit: 1 }))).items;
    expect(rows[0]?.refs[rows[0].recordId]).toEqual({ table: 'role_grants', label: expect.stringMatching(/^Audit head: [A-Z]/) as string });
    const [[user]] = await as('system:test', [["insert into radcore.users (email, display_name, role) values ($1, 'Asha Rao', $2) returning id",
      [`${key}@example.com`, key]]]) as [[{ id: string }]];
    const person = (await runInTransaction(db, read, admin, randomUUID(), (ctx) =>
      listAuditTrailPage(ctx, { filter: { occurred: range, recordId: user?.id ?? '' }, limit: 1 }))).items;
    expect(person[0]?.refs[key]).toEqual({ table: 'roles', label: 'Audit head' });
    // The role and both its limits share one record id: each row keeps its own table.
    await as('system:test', [['insert into radcore.discount_limits (role, max_percent) values ($1, 5)', [key]],
      ['insert into radcore.purchase_order_limits (role, max_total) values ($1, 100)', [key]]]);
    const shared = (await runInTransaction(db, read, admin, randomUUID(), (ctx) =>
      listAuditTrailPage(ctx, { filter: { occurred: range, recordId: key }, limit: 10 }))).items;
    expect(shared.map((r) => r.tableName).toSorted()).toEqual(['discount_limits', 'purchase_order_limits', 'roles']);
    expect(shared.map((r) => r.refs[key])).toEqual(shared.map((r) => ({ table: r.tableName, label: 'Audit head' })));
  });

  it('names each of the places a setting holds, and leaves a file\u2019s store address out (RAD-277)', async () => {
    const [places] = await as('system:test', [["insert into radcore.locations (code, name, kind) values ($1, $1, 'store'), ($2, $2, 'store') returning id, name",
      [`AP-${randomBytes(4).toString('hex')}`, `AP-${randomBytes(4).toString('hex')}`]]]) as [{ id: string; name: string }[]];
    const key = settingKey();
    await as('system:test', [['insert into radcore.settings (key, value) values ($1, to_jsonb($2::text))', [key, places.map((p) => p.id).join(',')]]]);
    const [row] = (await runInTransaction(db, read, { ...admin, permissions: ['audit:read', 'locations:read'] }, randomUUID(), (ctx) =>
      listAuditTrailPage(ctx, { filter: { occurred: range, recordId: key }, limit: 1 }))).items;
    expect(places.map((p) => row?.refs[p.id])).toEqual(places.map((p) => ({ table: 'locations', label: p.name })));
    const [[added]] = await as('system:test', [["insert into radcore.files (kind, store_key, filename, content_type, size, status) values ('item_picture', $1, 'a.png', 'image/png', 1, 'ready') returning id",
      [`item_picture/${randomUUID()}`]]]) as [[{ id: string }]];
    const [file] = (await list({ tableName: 'files', recordId: added?.id ?? '' }, 1)).items;
    expect(Object.keys(file?.changed ?? {})).toContain('kind');
    expect(Object.keys(file?.changed ?? {})).not.toContain('store_key');
  });

  it('reads a record\'s history newest first, each value on its side, and who did it by name (RC-030)', async () => {
    const [[user]] = await as('system:test', [["insert into radcore.users (email, display_name, role) values ($1, 'Asha Rao', 'sales') returning id",
      [`asha.${randomBytes(4).toString('hex')}@example.com`]]]) as [[{ id: string }]];
    const key = settingKey();
    await as(`user:${user?.id ?? ''}`, [
      ["insert into radcore.settings (key, value) values ($1, '\"A\"')", [key]],
      ["update radcore.settings set value = '\"B\"' where key = $1", [key]],
      ["delete from radcore.settings where key = $1", [key]],
    ]);
    const { items } = await list({ tableName: 'settings', recordId: key });
    expect(items.map((r) => [r.op, r.changed])).toEqual([
      ['delete', { value: { old: 'B' } }],
      ['update', { value: { old: 'A', new: 'B' } }],
      ['insert', { value: { new: 'A' } }],
    ]);
    expect(items[0]?.principal).toEqual({ kind: 'user', id: user?.id, displayName: 'Asha Rao' });
    // The same rows by the person's id, as the screen's person picker sends it, and by op.
    expect((await list({ principal: user?.id ?? '', op: 'update' })).items.map((r) => r.recordId)).toEqual([key]);
  });

  it("arrives with personal data as stored, \"[redacted]\" on both sides, and names a system principal", async () => {
    const [[user]] = await as('system:test', [["insert into radcore.users (email, display_name, role) values ($1, 'Ravi', 'sales') returning id",
      [`ravi.${randomBytes(4).toString('hex')}@example.com`]]]) as [[{ id: string }]];
    await as('system:test', [["update radcore.users set display_name = 'Ravi K' where id = $1", [user?.id]]]);
    const { items } = await list({ tableName: 'users', recordId: user?.id ?? '' });
    expect(items.map((r) => r.changed['display_name'])).toEqual([{ old: '[redacted]', new: '[redacted]' }, { new: '[redacted]' }]);
    expect(JSON.stringify(items)).not.toMatch(/Ravi|ravi\./);
    expect(items[0]?.principal).toEqual({ kind: 'system', id: 'test', displayName: null });
  });

  // ADR-001 §7a (RAD-89): a cost column is kept as it is, so the trail masks its values for a viewer without cost:read,
  // even one holding audit:read (roles are data, RAD-83), and shows them to one with it.
  it('masks a purchase price on both sides without cost:read, and shows it with cost:read (COST_COLUMNS)', async () => {
    const name = `Audit cost ${randomBytes(4).toString('hex')}`;
    const [[category]] = await as('system:test', [['insert into radcore.item_categories (name) values ($1) returning id', [name]]]) as [[{ id: string }]];
    const [[item]] = await as('system:test', [[`insert into radcore.items (sku, name, category_id, hsn, unit, purchase_price)
      values ($1, 'Audit scooter', $2, '87116020', 'NOS', '64000.5') returning id`, [`AC-${randomBytes(4).toString('hex')}`, category?.id]]]) as [[{ id: string }]];
    await as('system:test', [["update radcore.items set purchase_price = '65000' where id = $1", [item?.id]]]);
    const priceAs = async (permissions: string[]) => (await runInTransaction(db, read, { ...admin, permissions }, randomUUID(), (ctx) =>
      listAuditTrailPage(ctx, { filter: { occurred: range, tableName: 'items', recordId: item?.id ?? '' }, limit: 10 })))
      .items.map((r) => r.changed['purchase_price']);
    expect(await priceAs(['audit:read'])).toEqual([{ old: { masked: '••••••' }, new: { masked: '••••••' } }, { new: { masked: '••••••' } }]);
    // The trigger keeps a numeric as to_jsonb writes it, a JSON number, as for every numeric column.
    expect(await priceAs(['audit:read', 'cost:read'])).toEqual([{ old: 64000.5, new: 65000 }, { new: 64000.5 }]);
  });

  it("pages one transaction's changes one at a time, in the order written, skipping none", async () => {
    const keys = [settingKey(), settingKey(), settingKey()];
    const principal = `system:paging-${randomBytes(4).toString('hex')}`;
    await as(principal, keys.map((k): [string, unknown[]] => ["insert into radcore.settings (key, value) values ($1, '1')", [k]]));
    const seen: string[] = [];
    let after: string | undefined;
    for (let pages = 0; pages < 5; pages++) {
      const page = await list({ principal }, 1, after);
      seen.push(...page.items.map((r) => r.recordId));
      if (page.next === null) break;
      after = page.next;
    }
    expect(seen).toEqual(keys.toReversed());
    await as(principal, keys.map((k): [string, unknown[]] => ['delete from radcore.settings where key = $1', [k]]));
  });

  it('answers range_too_long past 92 days, both ends counted', async () => {
    await expect(runInTransaction(db, read, admin, randomUUID(), (ctx) => listAuditTrailPage(ctx,
      { filter: { occurred: { from: '2026-01-01', to: '2026-04-03' } }, limit: 10 }))).rejects.toMatchObject({ code: 'range_too_long' });
  });

  it('lists the audited tables, without the machinery that is only stamped', async () => {
    const { tables } = await runInTransaction(db, read, admin, randomUUID(), (ctx) => listAuditedTablesList(ctx));
    expect(tables).toEqual(expect.arrayContaining(['settings', 'users', 'secrets']));
    expect(tables).not.toContain('saved_once');
    expect(tables).not.toContain('jobs_outbox');
    expect(tables).toEqual(tables.toSorted());
  });
});
