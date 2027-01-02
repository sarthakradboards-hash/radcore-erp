// RAD-38 (RC-037, ADR-001 §8b): maker-checker over real HTTP on PostgreSQL 16. A module's approval (here a fixture
// "order" with its lines, audited tables of this file's own) is requested by its maker and decided by a second person:
// never the requester, never anyone who changed the order or its lines since its last approval (read from the audit
// log), never an account made after the request, only the exact version the approver saw, only while pending, only
// once, and only within the approver's scope. Here in tools/ because server code may not call fetch (ADR-002 L8).
import { randomBytes, randomUUID } from 'node:crypto';
import { filingUndoSpec, periodUnlockSpec } from '@radcore/lib-accounts';
import { bankSpec, monthSpec, salarySpec } from '@radcore/lib-payroll';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { decideApproval, defineApproval, loadConfig, requestApproval, type ApprovalSpec, type Principal } from '@radcore/lib-platform';
import { runInTransaction } from '@radcore/lib-platform/runtime';
import { testPassword, testSettings } from '@radcore/test-helpers';
import { eq } from 'drizzle-orm';
import { boolean, text, uuid } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import { radcore } from '../packages/db/src/columns.ts';
import { moduleTx } from '../packages/db/src/module-tx.ts';
import { createDatabase } from '../packages/lib-platform/src/db/client.ts';

// The owner login: this file makes two tables of its own in radcore, audited like a module's (RAD-24, RAD-30): the
// audit trigger works only there, and the maker rule reads what it writes.
const url = process.env['TEST_DATABASE_OWNER_URL'];
const tag = randomBytes(4).toString('hex');
const [ORDERS, LINES] = [`t_orders_${tag}`, `t_order_lines_${tag}`];
const orders = radcore.table(ORDERS, { id: uuid().primaryKey().defaultRandom(), amount: text().notNull(),
  status: text().notNull().default('draft'), hidden: boolean().notNull().default(false),
  // Stamped by the database (ADR-005 §5); declared here only to read it.
  createdBy: text() });
const lines = radcore.table(LINES, { id: uuid().primaryKey().defaultRandom(), orderId: uuid().notNull(), qty: text().notNull() });
const ordersTx = moduleTx({ orders, lines });
const STAMPS = `created_at timestamptz not null default now(),
  created_by text not null default nullif(current_setting('app.principal', true), ''),
  updated_at timestamptz not null default now(),
  updated_by text not null default nullif(current_setting('app.principal', true), '')`;
const KIND = `test-order-${tag}`;
const PERM = 'orders:approve';
// The module's read key, which record scope checks: everyone here reads orders, and the own-scope test reads only its own.
const READ = 'orders:read';
const contracts = approvalContracts(KIND, PERM);
const config = () => loadConfig(testSettings({ DATABASE_URL: `postgres://radcore:${testPassword()}@127.0.0.1:1/radcore` }), 'api');
const ORIGIN = config().publicOrigin;
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const logger = () => ({ info: vi.fn<(m: string) => void>(), error: vi.fn<(m: string, e?: unknown) => void>() });
const person = (userId: string, permissions = [PERM, READ]): Principal => ({ kind: 'user', userId, permissions });

// The module's part: the figures the approver sees (the amount and every line), and what each decision does. Record
// scope is ctx.can over who made the order (RAD-35); `hidden` stands in for any other rule a module adds.
const approvedRuns = vi.fn<(id: string) => void>();
const spec: ApprovalSpec<{ amount: string; lines: { id: string; qty: string }[] }> = {
  kind: KIND,
  table: ORDERS,
  parts: [LINES],
  async version(ctx, id, { forUpdate }) {
    const query = ordersTx(ctx).select({ amount: orders.amount, hidden: orders.hidden, owner: orders.createdBy }).from(orders)
      .where(eq(orders.id, id));
    const [row] = forUpdate ? await query.for('update') : await query;
    if (row === undefined || row.hidden || !ctx.can(READ, { owner: row.owner ?? '' })) return null;
    const its = await ordersTx(ctx).select({ id: lines.id, qty: lines.qty }).from(lines).where(eq(lines.orderId, id)).orderBy(lines.id);
    return { amount: row.amount, lines: its };
  },
  async approved(ctx, id) {
    approvedRuns(id);
    await ordersTx(ctx).update(orders).set({ status: 'approved' }).where(eq(orders.id, id));
  },
  async rejected(ctx, id) {
    await ordersTx(ctx).update(orders).set({ status: 'rejected' }).where(eq(orders.id, id));
  },
};

// A spec breaking §8b's rule: its rejected() changes what is approved (the amount), not only the status.
const BAD_KIND = `test-bad-order-${tag}`;
const badContracts = approvalContracts(BAD_KIND, PERM);
const badSpec: typeof spec = {
  ...spec,
  kind: BAD_KIND,
  async rejected(ctx, id) {
    await ordersTx(ctx).update(orders).set({ status: 'rejected', amount: '0.00' }).where(eq(orders.id, id));
  },
};

describe.skipIf(!url)('maker-checker', () => {
  const pool = new pg.Pool({ connectionString: url, max: 6 });
  const db = createDatabase(pool, { orders, lines });
  const people: { maker: string; approver: string; second: string } = { maker: '', approver: '', second: '' };

  // A person, made now, in a transaction of their own: created_at is when it commits.
  const newUser = async (): Promise<string> => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.principal', 'system:test', true)");
      const { rows } = await client.query<{ id: string }>("insert into radcore.users (email, display_name, role) values ($1, $2, 'sales') returning id",
        [`approver-${randomUUID()}@example.test`, 'Test person']);
      await client.query('commit');
      return rows[0]?.id ?? '';
    } finally {
      client.release();
    }
  };

  beforeAll(async () => {
    // One transaction, so the schema guards (tools/schema.test.ts) never see the tables unattached.
    await pool.query(`begin;
      create table radcore.${ORDERS} (id uuid primary key default gen_random_uuid(), amount text not null,
        status text not null default 'draft', hidden boolean not null default false, ${STAMPS});
      create table radcore.${LINES} (id uuid primary key default gen_random_uuid(),
        order_id uuid not null references radcore.${ORDERS} (id), qty text not null, ${STAMPS});
      create index on radcore.${LINES} (order_id);
      select radcore.audit_attach('${ORDERS}', keep => array['amount', 'status', 'hidden']);
      select radcore.audit_attach('${LINES}', keep => array['order_id', 'qty'], owner => 'order_id', owner_table => '${ORDERS}');
      commit`);
    people.maker = await newUser();
    people.approver = await newUser();
    people.second = await newUser();
  });
  afterAll(async () => {
    await pool.query(`drop table radcore.${LINES}, radcore.${ORDERS}`);
    await pool.end();
  });

  // A change as `who`, in a transaction of its own, as a module's service would make it: the audit log records who.
  const as = (who: Principal, change: (tx: ReturnType<typeof ordersTx>) => Promise<unknown>) =>
    runInTransaction(db, WRITE, who, randomUUID(), async (ctx) => { await change(ordersTx(ctx)); });
  const job: Principal = { kind: 'system', name: 'nightly-prices', permissions: [] };
  // The maker sends it (again): a new request, which supersedes the pending one.
  const sendAgain = (orderId: string) =>
    runInTransaction(db, WRITE, person(people.maker, [READ]), randomUUID(), (ctx) => requestApproval(ctx, spec, orderId));
  // An order with one line, made and sent for approval by its maker; every test makes its own.
  const requested = async (amount = '1500.00') => {
    const ids = { orderId: randomUUID(), lineId: randomUUID() };
    await as(person(people.maker, [READ]), async (tx) => {
      await tx.insert(orders).values({ id: ids.orderId, amount });
      await tx.insert(lines).values({ id: ids.lineId, orderId: ids.orderId, qty: '2' });
    });
    return { ...ids, ...await sendAgain(ids.orderId) };
  };
  const orderStatus = async (id: string) => (await pool.query<{ status: string }>(
    `select status from radcore.${ORDERS} where id = $1`, [id])).rows[0]?.status;
  const approval = async (id: string) => (await pool.query<{ status: string; decided_by: string | null; reason: string | null }>(
    'select status, decided_by, reason from radcore.approvals where id = $1', [id])).rows[0];

  async function serve(principal: Principal, fn: (call: (method: string, path: string, body?: unknown) => Promise<Response>) => Promise<void>) {
    const app = createApp(config(), logger(), { db, authenticate: async () => principal, routes: [...defineApproval(contracts, spec), ...defineApproval(badContracts, badSpec)] });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      await fn((method, path, body) => fetch(`http://127.0.0.1:${server.port}${path}`, {
        method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', origin: ORIGIN, 'idempotency-key': randomUUID() },
      }));
    } finally {
      await server.stop();
    }
  }
  const decide = (call: (m: string, p: string, b?: unknown) => Promise<Response>, id: string, body: object) =>
    call('POST', `/approvals/${KIND}/${id}/decision`, body);
  const codeOf = async (res: Response) => [res.status, (await res.json() as { code?: string; status?: string }).code ?? ''];

  it('lists and shows a pending request with the version the approver sees and its hash', async () => {
    const { orderId, id, versionHash } = await requested('2500.00');
    await serve(person(people.approver), async (call) => {
      const list = await (await call('GET', `/approvals/${KIND}?input=${encodeURIComponent(JSON.stringify({ filter: {}, limit: 100 }))}`)).json() as
        { items: { id: string; recordId: string; requestedBy: object }[] };
      // The requester by name (ui-2 on RAD-98), never the stored "user:<id>" key.
      const maker = { kind: 'user', id: people.maker, displayName: 'Test person' };
      expect(list.items).toContainEqual(expect.objectContaining({ id, recordId: orderId, requestedBy: maker }));
      const shown = await call('GET', `/approvals/${KIND}/${id}`);
      expect([shown.status, await shown.json()]).toEqual([200, expect.objectContaining({ id, status: 'pending', requestedBy: maker, decidedBy: null,
        version: { amount: '2500.00', lines: [{ id: expect.any(String), qty: '2' }] }, versionHash, currentHash: versionHash,
        changed: false, blocked: null })]);
    });
  });

  it('never lets the maker decide their own request, either way (RC-037)', async () => {
    const { id, versionHash, orderId } = await requested();
    await serve(person(people.maker), async (call) => {
      expect(await codeOf(await decide(call, id, { decision: 'approve', versionHash }))).toEqual([422, 'own_request']);
      expect(await codeOf(await decide(call, id, { decision: 'reject', reason: 'never mind' }))).toEqual([422, 'own_request']);
    });
    expect([await orderStatus(orderId), (await approval(id))?.status]).toEqual(['draft', 'pending']);
  });

  const become = (userId: string, role: string) => pool.query(`with p as (select set_config('app.principal', 'system:test', true))
    update radcore.users set role = $2, role_since = clock_timestamp() from p where id = $1`, [userId, role]);
  const asOwner = async () => {
    const userId = await newUser();
    await become(userId, 'owner');
    return userId;
  };
  // An order the given person made and asked about, then changed by nobody else.
  const askedBy = async (who: string) => {
    const orderId = randomUUID();
    await as(person(who, [READ]), async (tx) => {
      await tx.insert(orders).values({ id: orderId, amount: '1500.00' });
    });
    return { orderId, ...await runInTransaction(db, WRITE, person(who, [READ]), randomUUID(), (ctx) => requestApproval(ctx, spec, orderId)) };
  };
  const tried = async (who: string, asked: { id: string; versionHash: string }, permissions?: string[]) => {
    let got: unknown;
    await serve(person(who, permissions), async (call) => {
      got = await codeOf(await decide(call, asked.id, { decision: 'approve', versionHash: asked.versionHash }));
    });
    return got;
  };

  it('lets the Owner decide what they asked for, and what they changed (D-041)', async () => {
    const owner = await asOwner();
    const own = await askedBy(owner);
    expect(await tried(owner, own)).toEqual([200, '']);
    expect((await approval(own.id))?.decided_by).toBe(`user:${owner}`);
    const theirs = await requested();
    await as(person(owner, [READ]), async (tx) => { await tx.update(lines).set({ qty: '3' }).where(eq(lines.id, theirs.lineId)); });
    expect(await tried(owner, { ...theirs, ...await sendAgain(theirs.orderId) })).toEqual([200, '']);
  });

  it('still needs a second person from an admin, a copy of the Owner role, an Owner made since, or one without the permission (D-041)', async () => {
    const admin = await newUser();
    await become(admin, 'admin');
    expect(await tried(admin, await askedBy(admin))).toEqual([422, 'own_request']);
    // A role key has letters and underscores only.
    const copy = `owner_copy_${tag.replace(/\d/g, (d) => 'ghijklmnop'.charAt(Number(d)))}`;
    await pool.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.roles (key, name, description) select $1, $1, 'For approvals.test.ts' from p`, [copy]);
    const copied = await newUser();
    await become(copied, copy);
    expect(await tried(copied, await askedBy(copied))).toEqual([422, 'own_request']);
    const late = await newUser();
    const before = await askedBy(late);
    await become(late, 'owner');
    expect(await tried(late, before)).toEqual([422, 'own_request']);
    const owner = await asOwner();
    expect(await tried(owner, await askedBy(owner), [READ])).toEqual([403, 'forbidden']);
  });

  it('keeps pay and closed books to two people, the Owner included (D-041)', () => {
    for (const s of [salarySpec, bankSpec, monthSpec, periodUnlockSpec, filingUndoSpec]) expect([s.kind, s.alwaysTwo]).toEqual([s.kind, true]);
  });

  it('refuses the Owner their own request of a kind that takes two people, in the code and in the database (D-041)', async () => {
    const owner = await asOwner();
    const own = await askedBy(owner);
    await expect(runInTransaction(db, WRITE, person(owner), randomUUID(), (ctx) => decideApproval(ctx, { ...spec, alwaysTwo: true }, own.id,
      { decision: 'approve', versionHash: own.versionHash }))).rejects.toMatchObject({ code: 'own_request' });
    // A salary change decided by the Owner who asked, written past the code; the statement fails, so nothing is kept.
    await expect(pool.query(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.approvals set kind = 'salary-change', status = 'approved', decided_by = requested_by, decided_at = now() from p where id = $1`,
      [own.id])).rejects.toMatchObject({ code: '23514', constraint: 'ck_approvals_decided' });
  });

  it('refuses in the database a request decided by its own requester who is not the Owner (D-041)', async () => {
    const maker = await askedBy(people.maker);
    await expect(pool.query(`with p as (select set_config('app.principal', 'system:test', true))
      update radcore.approvals set status = 'approved', decided_by = requested_by, decided_at = now() from p where id = $1`, [maker.id]))
      .rejects.toMatchObject({ code: '23514', constraint: 'ck_approvals_decided' });
  });

  it('stamps a test\'s user before the moment it was made, so one made alongside a request is older (test-database.ts)', async () => {
    const { rows } = await pool.query<{ earlier: boolean }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Test person', 'sales' from p returning created_at < now() as earlier`,
    [`older-${randomUUID()}@example.test`]);
    expect(rows[0]?.earlier).toBe(true);
  });

  it('refuses an approver whose account was made after the request', async () => {
    const { id, versionHash } = await requested();
    const fresh = await newUser();
    await serve(person(fresh), async (call) => {
      expect(await codeOf(await decide(call, id, { decision: 'approve', versionHash }))).toEqual([422, 'approver_too_new']);
    });
  });

  it('approves only the exact version requested and seen: a changed record or another screen is version_changed', async () => {
    const { id, versionHash, orderId } = await requested('1000.00');
    await serve(person(people.approver), async (call) => {
      // The screen showed another version.
      expect(await codeOf(await decide(call, id, { decision: 'approve', versionHash: 'f'.repeat(64) }))).toEqual([422, 'version_changed']);
      // The record changed after the request.
      await as(person(people.maker, [READ]), (tx) => tx.update(orders).set({ amount: '9000.00' }).where(eq(orders.id, orderId)));
      expect(await codeOf(await decide(call, id, { decision: 'approve', versionHash }))).toEqual([422, 'version_changed']);
      expect(await (await call('GET', `/approvals/${KIND}/${id}`)).json()).toMatchObject({ changed: true, version: { amount: '9000.00' } });
    });
    expect([await orderStatus(orderId), (await approval(id))?.status]).toEqual(['draft', 'pending']);
  });

  it('approves once: the module applies it, the row names the approver, and a second decision is not_pending', async () => {
    const { id, versionHash, orderId } = await requested();
    await serve(person(people.approver), async (call) => {
      const ok = await decide(call, id, { decision: 'approve', versionHash });
      expect([ok.status, await ok.json()]).toEqual([200, { status: 'approved' }]);
      expect(await codeOf(await decide(call, id, { decision: 'reject', reason: 'too late' }))).toEqual([422, 'not_pending']);
    });
    expect([await orderStatus(orderId), await approval(id)]).toEqual(['approved',
      { status: 'approved', decided_by: `user:${people.approver}`, reason: null }]);
  });

  it('rejects with a reason only, and the module sends it back', async () => {
    const { id, orderId } = await requested();
    await serve(person(people.approver), async (call) => {
      expect(await codeOf(await decide(call, id, { decision: 'reject' }))).toEqual([400, 'invalid_input']);
      expect(await codeOf(await decide(call, id, { decision: 'approve' }))).toEqual([400, 'invalid_input']);
      expect((await decide(call, id, { decision: 'reject', reason: 'Wrong supplier' })).status).toBe(200);
    });
    expect([await orderStatus(orderId), await approval(id)]).toEqual(['rejected',
      { status: 'rejected', decided_by: `user:${people.approver}`, reason: 'Wrong supplier' }]);
  });

  it('supersedes a pending request when the record is sent again: the old one is not_pending', async () => {
    const first = await requested();
    const again = await sendAgain(first.orderId);
    await serve(person(people.approver), async (call) => {
      expect(await codeOf(await decide(call, first.id, { decision: 'approve', versionHash: first.versionHash }))).toEqual([422, 'not_pending']);
      expect((await decide(call, again.id, { decision: 'approve', versionHash: again.versionHash })).status).toBe(200);
    });
    expect((await approval(first.id))?.status).toBe('superseded');
  });

  it('takes two approvers at once one after the other: one approves, the other finds it decided', async () => {
    const { id, versionHash, orderId } = await requested();
    const results = await Promise.all([people.approver, people.second].map((who) => new Promise<unknown[]>((done, fail) => {
      serve(person(who), async (call) => done(await codeOf(await decide(call, id, { decision: 'approve', versionHash })))).catch(fail);
    })));
    expect(results.map(([status]) => status).sort()).toEqual([200, 422]);
    expect(results).toContainEqual([422, 'not_pending']);
    expect(approvedRuns.mock.calls.filter(([o]) => o === orderId)).toHaveLength(1);
  });

  it('hides a record outside the approver\'s scope: not listed, not shown, not decided (404)', async () => {
    const { id, versionHash, orderId } = await requested('700.00');
    // Out of the approver's scope from here on (the maker could see it).
    await as(job, (tx) => tx.update(orders).set({ hidden: true }).where(eq(orders.id, orderId)));
    await serve(person(people.approver), async (call) => {
      const list = await (await call('GET', `/approvals/${KIND}?input=${encodeURIComponent(JSON.stringify({ filter: {}, limit: 100 }))}`)).json() as
        { items: { id: string }[] };
      expect(list.items.map((i) => i.id)).not.toContain(id);
      expect(await codeOf(await call('GET', `/approvals/${KIND}/${id}`))).toEqual([404, 'not_found']);
      expect(await codeOf(await decide(call, id, { decision: 'approve', versionHash }))).toEqual([404, 'not_found']);
    });
  });

  // RAD-35's hook: an approver whose role reads orders only over their own records gets 404 on someone else's
  // order, from the list, the request and the decision alike, exactly as for no such record (RAD-7).
  it("hides another person's order from an approver who may read only their own (ctx.can, 404)", async () => {
    const { id, versionHash } = await requested('800.00');
    const ownOnly: Principal = { kind: 'user', userId: people.second, permissions: [PERM, READ], ownScope: [READ] };
    await serve(ownOnly, async (call) => {
      const list = await (await call('GET', `/approvals/${KIND}?input=${encodeURIComponent(JSON.stringify({ filter: {}, limit: 100 }))}`)).json() as
        { items: { id: string }[] };
      expect(list.items.map((i) => i.id)).not.toContain(id);
      expect(await codeOf(await call('GET', `/approvals/${KIND}/${id}`))).toEqual([404, 'not_found']);
      expect(await codeOf(await decide(call, id, { decision: 'approve', versionHash }))).toEqual([404, 'not_found']);
    });
    // The same request, for an approver whose role reaches every order: shown as usual.
    await serve(person(people.approver), async (call) => {
      expect((await call('GET', `/approvals/${KIND}/${id}`)).status).toBe(200);
    });
  });

  // Approving is a key of its own: held over one's own records only, a wider edit or read key doesn't stand in for it.
  it("keeps another person's request from an approver who approves only their own, and shows them their own", async () => {
    const { id, orderId } = await requested('850.00');
    const ownOnly = (userId: string): Principal => ({ kind: 'user', userId, permissions: [PERM, READ], ownScope: [PERM] });
    const queue = async (call: Parameters<typeof decide>[0]) => ((await (await call('GET', `/approvals/${KIND}?input=${encodeURIComponent(JSON.stringify({ filter: {}, limit: 100 }))}`))
      .json()) as { items: { id: string }[] }).items.map((i) => i.id);
    await serve(ownOnly(people.second), async (call) => {
      expect(await queue(call)).not.toContain(id);
      expect(await codeOf(await call('GET', `/approvals/${KIND}/${id}`))).toEqual([404, 'not_found']);
      expect(await codeOf(await decide(call, id, { decision: 'reject', reason: 'Not mine' }))).toEqual([404, 'not_found']);
    });
    // Whoever asked keeps it, though the record isn't theirs.
    const asked = await runInTransaction(db, WRITE, person(people.second, [READ]), randomUUID(), (ctx) => requestApproval(ctx, spec, orderId));
    await serve(ownOnly(people.second), async (call) => {
      expect(await queue(call)).toContain(asked.id);
      expect((await call('GET', `/approvals/${KIND}/${asked.id}`)).status).toBe(200);
    });
  });

  it("counts what the queue lists, in the reader's scope (Home, RAD-194)", async () => {
    await requested('900.00');
    const ownOnly: Principal = { kind: 'user', userId: people.second, permissions: [PERM, READ], ownScope: [READ] };
    for (const who of [person(people.approver), ownOnly]) {
      await serve(who, async (call) => {
        const list = await (await call('GET', `/approvals/${KIND}?input=${encodeURIComponent(JSON.stringify({ filter: {}, limit: 100 }))}`)).json() as
          { items: unknown[] };
        expect(await (await call('GET', `/approval-counts/${KIND}?input=%7B%7D`)).json()).toEqual({ pending: list.items.length });
      });
    }
    // Without the queue's key, a count is refused as the list is.
    await serve(person(people.approver, ['orders:read']), async (call) => {
      expect(await codeOf(await call('GET', `/approval-counts/${KIND}?input=%7B%7D`))).toEqual([403, 'forbidden']);
    });
  });

  it('lets only a person holding the permission decide: not a system principal, not someone without it', async () => {
    const { id, versionHash } = await requested();
    await serve({ kind: 'system', name: 'nightly', permissions: [PERM] }, async (call) => {
      expect(await codeOf(await decide(call, id, { decision: 'approve', versionHash }))).toEqual([403, 'forbidden']);
    });
    await serve(person(people.approver, ['orders:read']), async (call) => {
      expect(await codeOf(await decide(call, id, { decision: 'approve', versionHash }))).toEqual([403, 'forbidden']);
    });
    expect((await approval(id))?.status).toBe('pending');
  });

  // The maker rule (the architect on RAD-38): whoever changed what is being approved since its last approval can't
  // approve it, however the request was sent and whoever changed it after them.

  it('refuses an approver who changed only a line since the last approval (own_request)', async () => {
    const { orderId, lineId } = await requested();
    await as(person(people.approver), (tx) => tx.update(lines).set({ qty: '20' }).where(eq(lines.id, lineId)));
    const { id, versionHash } = await sendAgain(orderId);
    await serve(person(people.approver), async (call) => {
      expect(await codeOf(await decide(call, id, { decision: 'approve', versionHash }))).toEqual([422, 'own_request']);
    });
    await serve(person(people.second), async (call) => {
      expect((await decide(call, id, { decision: 'approve', versionHash })).status).toBe(200);
    });
  });

  it('still refuses an approver whose change someone else changed again afterwards', async () => {
    const { orderId } = await requested();
    await as(person(people.approver), (tx) => tx.update(orders).set({ amount: '1600.00' }).where(eq(orders.id, orderId)));
    await as(person(people.second), (tx) => tx.update(orders).set({ amount: '1650.00' }).where(eq(orders.id, orderId)));
    const { id, versionHash } = await sendAgain(orderId);
    await serve(person(people.approver), async (call) => {
      expect(await codeOf(await decide(call, id, { decision: 'approve', versionHash }))).toEqual([422, 'own_request']);
    });
  });

  it("counts only changes since the record's last approval", async () => {
    const { orderId } = await requested();
    await as(person(people.approver), (tx) => tx.update(orders).set({ amount: '1700.00' }).where(eq(orders.id, orderId)));
    const first = await sendAgain(orderId);
    await serve(person(people.second), async (call) => {
      expect((await decide(call, first.id, { decision: 'approve', versionHash: first.versionHash })).status).toBe(200);
    });
    // After that approval only the maker changes it, so the approver's earlier change no longer counts.
    await as(person(people.maker, [READ]), (tx) => tx.update(orders).set({ amount: '1800.00' }).where(eq(orders.id, orderId)));
    const next = await sendAgain(orderId);
    await serve(person(people.approver), async (call) => {
      expect((await decide(call, next.id, { decision: 'approve', versionHash: next.versionHash })).status).toBe(200);
    });
  });

  it("doesn't count a job's change: a job is no maker", async () => {
    const { orderId } = await requested();
    await as(job, (tx) => tx.update(orders).set({ amount: '1550.00' }).where(eq(orders.id, orderId)));
    const { id, versionHash } = await sendAgain(orderId);
    await serve(person(people.approver), async (call) => {
      expect((await decide(call, id, { decision: 'approve', versionHash })).status).toBe(200);
    });
    expect((await pool.query("select count(*)::int as n from radcore.audit_log where table_name = $1 and record_id = $2 "
      + "and created_by = 'system:nightly-prices'", [ORDERS, orderId])).rows[0]).toEqual({ n: 1 });
  });

  it("doesn't make the approver a maker of the next approval by what approving wrote", async () => {
    const first = await requested();
    await serve(person(people.approver), async (call) => {
      expect((await decide(call, first.id, { decision: 'approve', versionHash: first.versionHash })).status).toBe(200);
    });
    // approved() set the order's status as the approver; only the maker changes it after that.
    await as(person(people.maker, [READ]), (tx) => tx.update(orders).set({ amount: '1900.00' }).where(eq(orders.id, first.orderId)));
    const next = await sendAgain(first.orderId);
    await serve(person(people.approver), async (call) => {
      expect((await decide(call, next.id, { decision: 'approve', versionHash: next.versionHash })).status).toBe(200);
    });
  });

  it('lets the person who rejected approve the fixed version: what a decision wrote is no change of theirs', async () => {
    const first = await requested();
    await serve(person(people.approver), async (call) => {
      expect((await decide(call, first.id, { decision: 'reject', reason: 'Amount is wrong' })).status).toBe(200);
    });
    // rejected() set the order's status as the approver; the maker fixes it and sends it again.
    await as(person(people.maker, [READ]), (tx) => tx.update(orders).set({ amount: '1450.00' }).where(eq(orders.id, first.orderId)));
    const next = await sendAgain(first.orderId);
    await serve(person(people.approver), async (call) => {
      expect((await decide(call, next.id, { decision: 'approve', versionHash: next.versionHash })).status).toBe(200);
    });
  });

  // A decision's own writes (architect on RAD-38): approved() and rejected() change only status and decision fields,
  // so they're no change of the decider's; any other change by the decider still counts.

  it('leaves the version as it was after a rejection, when nothing else changed', async () => {
    const { id, versionHash } = await requested();
    await serve(person(people.approver), async (call) => {
      expect((await decide(call, id, { decision: 'reject', reason: 'Check the supplier' })).status).toBe(200);
      expect(await (await call('GET', `/approvals/${KIND}/${id}`)).json())
        .toMatchObject({ status: 'rejected', versionHash, currentHash: versionHash, changed: false,
          decidedBy: { kind: 'user', id: people.approver, displayName: 'Test person' } });
    });
  });

  it('refuses a decision whose spec changes what is approved, and rolls it back', async () => {
    const { orderId } = await requested();
    const bad = await runInTransaction(db, WRITE, person(people.maker, [READ]), randomUUID(), (ctx) => requestApproval(ctx, badSpec, orderId));
    await serve(person(people.approver), async (call) => {
      const res = await call('POST', `/approvals/${BAD_KIND}/${bad.id}/decision`, { decision: 'reject', reason: 'No' });
      expect(await codeOf(res)).toEqual([500, 'server_error']);
    });
    expect([(await approval(bad.id))?.status, (await pool.query<{ amount: string }>(
      `select amount from radcore.${ORDERS} where id = $1`, [orderId])).rows[0]?.amount]).toEqual(['pending', '1500.00']);
  });

  it('refuses the rejecter who then corrected it themselves: their correction counts', async () => {
    const first = await requested();
    await serve(person(people.approver), async (call) => {
      expect((await decide(call, first.id, { decision: 'reject', reason: 'Amount is wrong' })).status).toBe(200);
    });
    await as(person(people.approver), (tx) => tx.update(orders).set({ amount: '1400.00' }).where(eq(orders.id, first.orderId)));
    const next = await sendAgain(first.orderId);
    await serve(person(people.approver), async (call) => {
      expect(await codeOf(await decide(call, next.id, { decision: 'approve', versionHash: next.versionHash }))).toEqual([422, 'own_request']);
    });
  });

  it('still counts the approver\'s later edit, made in a transaction of its own', async () => {
    const first = await requested();
    await serve(person(people.approver), async (call) => {
      expect((await decide(call, first.id, { decision: 'approve', versionHash: first.versionHash })).status).toBe(200);
    });
    await as(person(people.approver), (tx) => tx.update(orders).set({ amount: '2100.00' }).where(eq(orders.id, first.orderId)));
    const next = await sendAgain(first.orderId);
    await serve(person(people.approver), async (call) => {
      expect(await codeOf(await decide(call, next.id, { decision: 'approve', versionHash: next.versionHash }))).toEqual([422, 'own_request']);
    });
  });

  // RAD-80: a part's write locks its record first (audit_attach's owner), so a save and a decision never overlap.

  it('makes a decision wait for a line save on its record, and then see it: version_changed, never approved', async () => {
    const { lineId, id, versionHash } = await requested();
    const save = await pool.connect();
    try {
      await save.query('begin');
      // If this test fails while the save is open, the server ends it, so it can't hold the tables past the test.
      await save.query("set local idle_in_transaction_session_timeout = '20s'");
      const savePid = (await save.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]?.pid;
      await save.query("select set_config('app.principal', $1, true)", [`user:${people.maker}`]);
      // Only the line: its lock_owner trigger takes the order's row lock first.
      await save.query(`update radcore.${LINES} set qty = '9' where id = $1`, [lineId]);
      await serve(person(people.approver), async (call) => {
        const deciding = decide(call, id, { decision: 'approve', versionHash });
        // The decision is waiting on the save while the save is open: some session is blocked by the save's own backend.
        // pg_locks and pg_blocking_pids are readable by any login (pg_stat_activity's queries aren't, in CI), and the
        // save's pid keeps other test files' waits out of it.
        await vi.waitFor(async () => expect((await pool.query<{ n: number }>('select count(*)::int as n from pg_locks '
          + 'where not granted and $1 = any(pg_blocking_pids(pid))', [savePid])).rows[0]?.n).toBeGreaterThanOrEqual(1),
        { timeout: 15_000, interval: 50 });
        await save.query('commit');
        expect(await codeOf(await deciding)).toEqual([422, 'version_changed']);
      });
    } finally {
      await save.query('rollback').catch(() => undefined);
      save.release();
    }
    expect((await approval(id))?.status).toBe('pending');
  }, 30_000);

  it('refuses a part attached with an owner column but no owner table, and the other way round', async () => {
    for (const args of ["owner => 'order_id'", `owner_table => '${ORDERS}'`]) {
      await expect(pool.query(`select radcore.audit_attach('${LINES}', keep => array['order_id', 'qty'], ${args})`))
        .rejects.toThrow('a part names both its owner column and its owner table');
    }
  });

  it("writes the record's id on its lines' audit rows (audit_attach owner =>)", async () => {
    const { orderId, lineId } = await requested();
    expect((await pool.query('select owner_id from radcore.audit_log where table_name = $1 and record_id = $2', [LINES, lineId])).rows)
      .toEqual([{ owner_id: orderId }]);
  });
});
