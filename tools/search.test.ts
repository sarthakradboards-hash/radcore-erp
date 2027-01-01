// RAD-208 on a real PostgreSQL, as the app login: the search finds only what the person may read, within their scope, and caps
// each kind; Home's numbers appear only for the areas their role may read. Each test makes its own rows, named by a random word.
import { randomBytes, randomUUID } from 'node:crypto';
import { homeNumbers, searchAll } from '@radcore/lib-service';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const READ = { readOnly: true, isolation: 'read committed' } as const;
const word = () => [...randomBytes(8)].map((b) => String.fromCharCode(97 + (b % 26))).join('');

describe.skipIf(!url || !superUrl)('search and Home numbers', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, READ, p, randomUUID(), fn);
  async function owner<T extends pg.QueryResultRow>(text: string, values: unknown[] = [], maker = 'system:test'): Promise<T[]> {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', $1, true)", [maker]);
      const { rows } = await c.query<T>(text, values);
      await c.query('commit');
      return rows;
    } catch (e) {
      await c.query('rollback');
      throw e;
    } finally {
      c.release();
    }
  }
  const person = (permissions: string[], own: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions, ownScope: own });
  const ALL = ['parties:read', 'items:read', 'sales:read', 'jobs:read', 'purchasing:read', 'leads:read'];
  const KINDS = ['bill', 'delivery', 'item', 'job', 'lead', 'order', 'party', 'purchaseOrder', 'quote'];

  /** One of each kind but an invoice, all carrying `w` in their name or number, and `technician`'s own. */
  async function seed(w: string, technician: string) {
    const [party] = await owner<{ id: string }>("insert into radcore.parties (name, customer, state_code, city) values ($1, true, '27', 'Pune') returning id", [`Party ${w}`]);
    const [cat] = await owner<{ id: string }>("insert into radcore.item_categories (name) values ($1) returning id", [`Cat ${w}`]);
    const [unit] = await owner<{ code: string }>('select code from radcore.units_of_measure limit 1');
    await owner("insert into radcore.items (sku, name, category_id, hsn, unit) values ($1, $2, $3, '6506', $4)", [`SKU-${w}`, `Item ${w}`, cat?.id, unit?.code]);
    await owner(`insert into radcore.sales_quotes (number, party_id, business_date, status, created_by, place_of_supply, taxable, cgst, sgst, igst, round_off, total)
      values ($1, $2, current_date, 'sent', $3, '27', 0, 0, 0, 0, 0, 0)`,
      [`QT-${w}`, party?.id, `user:${technician}`], `user:${technician}`);
    await owner("insert into radcore.jobs (number, status, model_text, issue, warranty, technician_id) values ($1, 'at_counter', 'Test model', 'no power', 'warranty', $2)", [`J-${w}`, `user:${technician}`]);
    const me = `user:${technician}`;
    const [place] = await owner<{ id: string }>("insert into radcore.locations (name, kind, code) values ($1, 'store', $2) returning id", [`Place ${w}`, `P-${w}`]);
    const [order] = await owner<{ id: string }>(`insert into radcore.sales_orders (number, party_id, business_date, status, created_by, place_of_supply, taxable, cgst, sgst, igst, round_off, total)
      values ($1, $2, current_date, 'confirmed', $3, '27', 0, 0, 0, 0, 0, 0) returning id`, [`SO-${w}`, party?.id, me], me);
    const [dn] = await owner<{ id: string }>(`insert into radcore.deliveries (order_id, party_id, location_id, business_date, owner)
      values ($1, $2, $3, current_date, $4) returning id`, [order?.id, party?.id, place?.id, me], me);
    await owner("update radcore.deliveries set status = 'posted', number = $2 where id = $1", [dn?.id, `DN-${w}`], me);
    await owner("insert into radcore.purchase_orders (number, party_id, business_date, status, close_reason) values ($1, $2, current_date, 'cancelled', 'test')",
      [`PO-${w}`, party?.id], me);
    await owner(`insert into radcore.purchase_bills (party_id, business_date, supplier_invoice_number, supplier_invoice_date, stated_total)
      values ($1, current_date, $2, current_date, 1)`, [party?.id, `SUP-${w}`], me);
    // Nobody else's: `me` owns it. Its phone and email are what no search may find or show.
    await owner("insert into radcore.leads (name, phone, email, owner, last_enquiry_at) values ($1, $2, $3, $4, now())",
      [`Lead ${w}`, `+9198${String(randomBytes(4).readUInt32BE() % 1e8).padStart(8, '0')}`, `${w}@example.test`, me], me);
  }

  it('finds one of each kind by name or number for someone who may read them all', async () => {
    const w = word();
    await seed(w, randomUUID());
    const { hits } = await as(person(ALL), (ctx) => searchAll(ctx, { q: w }));
    expect(hits.map((h) => h.kind).sort()).toEqual(KINDS);
    expect(['order', 'delivery', 'purchaseOrder', 'bill', 'lead'].map((k) => hits.find((h) => h.kind === k)?.title))
      .toEqual([`SO-${w}`, `DN-${w}`, `PO-${w}`, `SUP-${w}`, `Lead ${w}`]);
    expect(hits.find((h) => h.kind === 'job')?.title).toBe(`J-${w}`);
    // The party's city is pii(), masked on the party read: search shows the name only.
    expect(hits.find((h) => h.kind === 'party')).toMatchObject({ title: `Party ${w}`, detail: null });
    expect(JSON.stringify(hits)).not.toContain('Pune');
    expect(JSON.stringify(hits)).not.toMatch(/[+]9198|@example/);
    for (const text of [`${w}@example.test`, '+9198']) expect((await as(person(ALL), (ctx) => searchAll(ctx, { q: text }))).hits.filter((h) => h.kind === 'lead')).toEqual([]);
  });

  it('shows nothing of a kind the person has no key for, and a person with no keys sees nothing', async () => {
    const w = word();
    await seed(w, randomUUID());
    const some = await as(person(['items:read']), (ctx) => searchAll(ctx, { q: w }));
    expect(some.hits.map((h) => h.kind)).toEqual(['item']);
    expect((await as(person([]), (ctx) => searchAll(ctx, { q: w }))).hits).toEqual([]);
  });

  it('keeps an own-scope key to the person’s own quotes and jobs', async () => {
    const w = word();
    const me = randomUUID();
    await seed(w, me);
    const OWN = ['sales:read', 'jobs:read', 'purchasing:read', 'leads:read'];
    const mine: Principal = { kind: 'user', userId: me, permissions: ALL, ownScope: OWN };
    expect((await as(mine, (ctx) => searchAll(ctx, { q: w }))).hits.map((h) => h.kind).sort()).toEqual(KINDS);
    const other = person(ALL, OWN);
    expect((await as(other, (ctx) => searchAll(ctx, { q: w }))).hits.map((h) => h.kind).sort()).toEqual(['item', 'party']);
  });

  it('lists the party typed exactly first, then names that start with it, then the rest (RAD-278 D-049)', async () => {
    const word = `Zq${randomBytes(6).toString('hex')}`;
    for (const name of [`A ${word} stores`, `${word} Motors`, word]) await owner("insert into radcore.parties (name, customer, state_code) values ($1, true, '27')", [name]);
    const { hits } = await as(person(ALL), (ctx) => searchAll(ctx, { q: word.toLowerCase() }));
    expect(hits.map((h) => h.title)).toEqual([word, `${word} Motors`, `A ${word} stores`]);
  });

  it('caps each kind at five and takes a % in the text as itself', async () => {
    const w = word();
    for (let i = 0; i < 7; i += 1) await owner("insert into radcore.parties (name, customer, state_code) values ($1, true, '27')", [`Many ${w} ${i}`]);
    expect((await as(person(ALL), (ctx) => searchAll(ctx, { q: w }))).hits.filter((h) => h.kind === 'party')).toHaveLength(5);
    expect((await as(person(ALL), (ctx) => searchAll(ctx, { q: '%' }))).hits.every((h) => h.title.includes('%'))).toBe(true);
  });

  it('counts only what the role may read, and a person’s own tasks', async () => {
    const me = randomUUID();
    await owner("insert into radcore.tasks (title, owner, due_on) values ('Late', $1, '2020-01-01'), ('Open', $1, null)", [`user:${me}`]);
    const p: Principal = { kind: 'user', userId: me, permissions: ['tasks:read'], ownScope: ['tasks:read'] };
    expect((await as(p, (ctx) => homeNumbers(ctx))).numbers).toEqual([{ key: 'tasksOpen', count: 2 }, { key: 'tasksOverdue', count: 1 }]);
    expect((await as(person([]), (ctx) => homeNumbers(ctx))).numbers).toEqual([]);
    const all = (await as(person(['jobs:read', 'sales:read', 'purchasing:read']), (ctx) => homeNumbers(ctx))).numbers.map((n) => n.key);
    expect(all).toEqual(['jobsOpen', 'salesDrafts', 'purchasingWaiting']);
  });
});
