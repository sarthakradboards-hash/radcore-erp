// RAD-162 (M5-16; ADR-009 §14; RC-038, GL-056) on PostgreSQL 16: step 3 of moving from Vyapar, the opening stock, on
// made-up sheets (the repo is public: no real export, masked or not, is ever a fixture). A dry run lists every problem
// by row and column; a commit makes an opening-balances document and asks a second person to approve it; nothing posts
// until then. Rejecting it undoes the step's commit, so the same file imports again; approving posts it, numbered OB,
// dated the day before the cut-over: the stock at its agreed value in a batch named by that number, the units with
// it, and one opening entry against Opening Balance Equity. In a database of its own (RAD-79's freshDatabase), dropped
// when it ends: its cut-over date and its commits are this file's alone. Closing the opening import (RAD-170) is refused
// while a document waits, and takes turns with a commit, whichever starts first. One test, in order, since each phase is the
// step's state for the next.
import { randomUUID } from 'node:crypto';
import { closeOpeningContract } from '@radcore/lib-accounts/contract';
import { quantityString, unitPriceString } from '@radcore/lib-common';
import { openFinancialYear } from '@radcore/lib-accounts';
import { addCategory, addItem, addPlace, closeOpeningImport, openingApprovalSpec, openingBalanceById, openingBalanceLinesPage, vyaparOpeningBalances, vyaparOpeningStock } from '@radcore/lib-stock';
import { decideApproval, defineImport, defineRoute, Settings, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { checkBooks } from '@radcore/lib-service';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rawOf } from '../packages/db/src/tx.ts';
import { freshDatabase } from './test-database.ts';
import { importRunner } from './import-runner.ts';
import { postDocument, SOURCE_TABLE } from './stock-posting.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const HEADER = 'SKU,Place,Quantity,Value,Serials,Chassis';

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the Vyapar opening stock tests must run, not skip');
});

describe.skipIf(!adminUrl)('the Vyapar opening stock step', { timeout: 120_000 }, () => {
  // The file's own database (RC-222: no shared `let` but this one, set once in beforeAll).
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void>; ids?: Map<string, string>;
    people?: Map<string, Principal & { kind: 'user' }> } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const su = () => made(own.su);
  const id = (k: string) => made(own.ids).get(k) ?? '';
  const who = (k: string) => made(made(own.people).get(k));
  const q = (text: string, values: unknown[] = []) => su().query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(made(own.db), WRITE, p, randomUUID(), fn);
  const system: Principal = { kind: 'user', userId: randomUUID(), permissions: [] };

  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    // The forced drop ends any connection still open (57P01), which is ours to expect; anything else is still thrown.
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    // The items step committed (a stand-in: its own tests are tools/vyapar-items.test.ts's), the cut-over on 1 Dec, the year.
    const { rows: [file] } = await q(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'import', $1, 'items.csv', 'text/csv', 10, 'ready' from p returning id`, [`import/${randomUUID()}`]);
    await q(`insert into radcore.import_runs (step, file_id, commit, status, sha256, rows) select 'sales.vyapar-items', $1, true,
      'committed', repeat('0', 64), 0 from p`, [(file as { id: string } | undefined)?.id]);
    await q(`insert into radcore.settings (key, value) select 'accounts.cut_over_date', to_json('2026-12-01'::text) from p`);
    await as(system, (ctx) => openFinancialYear(ctx, '2026-11-01'));
    await q(`insert into radcore.units_of_measure (code, name, decimals) select 'NOS', 'Numbers', 0 from p on conflict do nothing`);
    const ids = new Map<string, string>();
    await as(system, async (ctx) => {
      const { id: categoryId } = await addCategory(ctx, { name: 'Made-up stock' });
      ids.set('pad', (await addItem(ctx, { sku: 'MU-PAD', name: 'Made-up pad', categoryId, hsn: '9991', unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false })).id);
      ids.set('bike', (await addItem(ctx, { sku: 'MU-BIKE', name: 'Made-up bike', categoryId, hsn: '9991', unit: 'NOS', barcode: null,
        serialised: true, hasChassis: true })).id);
      ids.set('spare', (await addItem(ctx, { sku: 'MU-SPARE', name: 'Made-up spare', categoryId, hsn: '9991', unit: 'NOS', barcode: null,
        serialised: true, hasChassis: false })).id);
      ids.set('a', (await addPlace(ctx, { code: 'MU-A', name: 'Made-up floor', kind: 'store' })).id);
      ids.set('b', (await addPlace(ctx, { code: 'MU-B', name: 'Made-up room', kind: 'stores' })).id);
    });
    own.ids = ids;
    // The importer, and two approvers made before anything is asked (approver_too_new): one who sees costs, one who doesn't.
    const people = new Map<string, Principal & { kind: 'user' }>();
    for (const [k, permissions] of [['importer', ['migration:write', 'cost:read', 'reports:read']], ['approver', ['migration:approve', 'cost:read']],
      ['blind', ['migration:approve']]] as const) {
      const { rows } = await q(`insert into radcore.users (email, display_name, role) select $1, $2, 'accounts' from p returning id`,
        [`${k}.${randomUUID()}@example.com`, k]);
      people.set(k, { kind: 'user', userId: (rows[0] as { id: string } | undefined)?.id ?? '', permissions: [...permissions] });
    }
    own.people = people;
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  const [startRoute, getRoute] = defineImport(vyaparOpeningStock);
  const balances = defineImport(vyaparOpeningBalances);
  const { job, files, upload, queued } = importRunner(() => made(own.db), q, 'stock.csv', [vyaparOpeningStock, vyaparOpeningBalances]);
  const closeRoute = defineRoute(closeOpeningContract, closeOpeningImport);
  const start = (p: Principal, fileId: string, commit: boolean, settings?: Settings) =>
    as(p, async (ctx) => (await startRoute?.service({ ...ctx, ...(settings === undefined ? {} : { settings }), jobs: { send: async (_j: unknown, input: unknown) => {
      queued.set((input as { runId: string }).runId, input); } } }, { fileId, commit }, { before: undefined })) as { id: string });
  type Run = { status: string; rows: number | null; problems: { row: number; column: string; message: string }[] };
  /** The job for a queued run, as the worker runs it. `started` sees its transaction before it does anything, `written`
   * holds it open before it commits: how a close is run at the same time. */
  const work = async (p: Principal & { kind: 'user' }, runId: string, o: { started?: (ctx: Ctx) => Promise<void>; written?: () => Promise<void> } = {}) => {
    await job.handle({ input: queued.get(runId), by: `user:${p.userId}` }, randomUUID(), {
      open: (principal, jobId, w, tx) => runInTransaction(made(own.db), tx ?? WRITE, principal, jobId, async (ctx) => {
        await o.started?.(ctx);
        const done = await w(ctx);
        await o.written?.();
        return done;
      }, files),
      load: async () => p, alert: async () => undefined, files,
    });
  };
  const result = (p: Principal, runId: string, get = getRoute) =>
    as(p, async (ctx) => get?.service(ctx, { id: runId }, { before: undefined }) as Promise<Run>);
  const run = async (p: Principal & { kind: 'user' }, fileId: string, commit: boolean, written?: () => Promise<void>) => {
    const { id: runId } = await start(p, fileId, commit);
    await work(p, runId, written === undefined ? {} : { written });
    return result(p, runId);
  };
  const backend = async (ctx: Ctx) => ((await rawOf(ctx.tx).execute(sql`select pg_backend_pid() pid`)) as unknown as { rows: { pid: number }[] }).rows[0]?.pid ?? 0;
  const waits = async (pid: number) => (await su().query('select 1 from pg_locks where pid = $1 and locktype = $2 and not granted', [pid, 'advisory'])).rowCount;
  /** POST /opening/close through its route: its backend, and how it ended. `held` keeps its transaction open. */
  const close = (held?: () => Promise<void>) => {
    const pid = Promise.withResolvers<number>();
    const done = code(as(who('approver'), async (ctx) => {
      pid.resolve(await backend(ctx));
      await closeRoute.service(ctx, {}, { before: undefined });
      await held?.();
    }));
    return { pid: pid.promise, done };
  };
  /** The close would succeed now: run, then rolled back. */
  const closable = () => close(async () => { throw Object.assign(new Error('rolled back'), { code: 'closable' }); }).done;
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as { code?: string }).code ?? String(e));
  /** The newest opening document and its pending approval request. */
  const latest = async () => {
    const { rows: [doc] } = await su().query<{ id: string; status: string; number: string | null }>(
      'select id, status, number from radcore.opening_balances order by created_at desc limit 1');
    const { rows: [request] } = await su().query<{ id: string; hash: string }>(`select id, version_digest hash from radcore.approvals
      where kind = 'opening-balances' and record_id = $1 and status = 'pending'`, [doc?.id]);
    return { doc, request };
  };
  const decide = (p: Principal, requestId: string, decision: 'approve' | 'reject', hash = '') =>
    as(p, (ctx) => decideApproval(ctx, openingApprovalSpec, requestId, decision === 'approve' ? { decision, versionHash: hash } : { decision, reason: 'Counts don’t match' }));

  it('checks, commits for approval, rejects and imports again, then posts the opening stock once approved', async () => {
    const importer = who('importer');
    // No cut-over date: refused before anything runs, a dry run too.
    expect(await code(start(importer, await upload(HEADER), false, new Settings([])))).toBe('cut_over_not_set');

    // A serial a unit already holds, typed exactly, is a problem of its row, not the database's to refuse (D-065).
    await as(system, (ctx) => postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: '2026-11-30', ins: [{ itemId: id('spare'),
      locationId: id('a'), qty: quantityString().parse('1'), rate: unitPriceString().parse('1'), batches: [{ batchNo: 'SP', qty: quantityString().parse('1') }],
      units: [{ serialNo: 'HELD-1' }] }] }));
    expect((await run(importer, await upload([HEADER, 'MU-SPARE,MU-B,1,1,HELD-1,'].join('\n')), false)).problems)
      .toEqual([{ row: 2, column: 'Serials', message: 'A unit of this item already has serial HELD-1' }]);

    // Every problem by row and column, and nothing written. A title line above the header, as an export has.
    const bad = await upload(['Made-up stock export', HEADER,
      'MU-PAD,MU-A,10,1500,,',
      'MU-NONE,MU-A,1,100,,',
      'MU-PAD,MU-NOWHERE,1,100,,',
      'MU-PAD,MU-B,2.5,100,,',
      'MU-BIKE,MU-A,2,90000,S1,C1',
      'MU-PAD,MU-A,1,100,,',
      'MU-PAD,MU-B,1,100,S9,',
      'MU-BIKE,MU-B,1,45000,S2,C1;C2',
      // A serial given again on another row of the same item and place.
      'MU-BIKE,MU-A,1,100,S1,C9'].join('\n'));
    expect((await run(importer, bad, false)).problems).toEqual([
      { row: 4, column: 'SKU', message: 'There’s no item with this SKU: import the items first' },
      { row: 5, column: 'Place', message: 'There’s no place with this code' },
      { row: 6, column: 'Quantity', message: 'This item counts in whole units' },
      { row: 7, column: 'Serials', message: 'Name a serial for each of the 2 units, separated by ;' },
      { row: 8, column: 'Place', message: 'This item is at this place on another row: give it one row' },
      { row: 9, column: 'Place', message: 'This item is at this place on another row: give it one row' },
      { row: 9, column: 'Serials', message: 'This item has no serial numbers: leave it blank' },
      { row: 10, column: 'Chassis', message: 'Give a chassis number for each serial, in the same order' },
      { row: 10, column: 'Chassis', message: 'Chassis C1 is on the sheet twice' },
      { row: 11, column: 'Serials', message: 'Serial S1 is on this item twice' },
    ]);
    // Two rows at one value are fine: each names its own units.
    expect((await run(importer, await upload([HEADER, 'MU-BIKE,MU-A,1,45000,A1,CA1', 'MU-BIKE,MU-A,1,45000,A2,CA2'].join('\n')), false)).problems).toEqual([]);

    // A clean sheet commits to a document waiting for approval: nothing in stock yet.
    const sheet = await upload([HEADER, 'MU-PAD,MU-A,10,"1,500.00",,', 'MU-PAD,MU-B,4,600,,', 'MU-BIKE,MU-A,2,"90,000",S1;S2,CH-1;CH-2',
      // The same item and place again, bought at another price (D-105).
      'MU-BIKE,MU-A,1,"30,000",S3,CH-3'].join('\n'));
    expect(await run(importer, sheet, false)).toMatchObject({ status: 'checked', problems: [] });
    expect(await run(importer, sheet, true)).toMatchObject({ status: 'committed', rows: 4 });
    const first = await latest();
    // The database keeps an item without serials to one row a place, whoever writes it.
    await expect(q(`insert into radcore.opening_balance_lines (opening_id, line_no, item_id, location_id, qty, value, units)
      select $1, 99, $2, $3, 1, 1, '[]' from p`, [first.doc?.id, id('pad'), id('a')])).rejects.toThrow('ux_opening_balance_lines_place');
    // Rows carrying units repeat, here in a transaction rolled back.
    const two = await su().connect();
    try {
      await two.query('begin');
      await two.query("set local app.principal = 'system:test'");
      for (const lineNo of [98, 99]) {
        await two.query(`insert into radcore.opening_balance_lines (opening_id, line_no, item_id, location_id, qty, value, units)
          values ($1, $2, $3, $4, 1, 1, '[{"serialNo":"X","chassisNo":null}]')`, [first.doc?.id, lineNo, id('bike'), id('a')]);
      }
    } finally {
      await two.query('rollback');
      two.release();
    }
    expect(first.doc?.status).toBe('draft');
    const header = await as(importer, (ctx) => openingBalanceById(ctx, { id: first.doc?.id ?? '' }));
    expect(header).toMatchObject({ kind: 'stock', status: 'draft', number: null, businessDate: '2026-11-30', lines: 4, totals: { value: '122100.00' },
      committedBy: { kind: 'user', id: importer.userId }, decidedBy: null, reason: null });
    const lines = await as(importer, (ctx) => openingBalanceLinesPage(ctx, { id: first.doc?.id ?? '', filter: {}, limit: 2 }));
    expect(lines.items.map((l) => [l.lineNo, l.sku, l.itemName, l.placeCode, l.qty, l.value])).toEqual([
      [1, 'MU-PAD', 'Made-up pad', 'MU-A', '10.000', '1500.00'], [2, 'MU-PAD', 'Made-up pad', 'MU-B', '4.000', '600.00']]);
    expect((await as(importer, (ctx) => openingBalanceLinesPage(ctx, { id: first.doc?.id ?? '', filter: {}, limit: 2, after: lines.next ?? undefined })))
      .items.map((l) => l.units)).toEqual([[{ serialNo: 'S1', chassisNo: 'CH-1' }, { serialNo: 'S2', chassisNo: 'CH-2' }], [{ serialNo: 'S3', chassisNo: 'CH-3' }]]);
    expect(await code(start(importer, await upload(HEADER), false))).toBe('opening_pending');
    // And the import can't be closed while it waits: it could never be decided after.
    expect(await close().done).toBe('opening_pending');

    // Rejected: the document ends, the step's commit is undone, and the same file imports again.
    await decide(who('approver'), first.request?.id ?? '', 'reject');
    expect((await latest()).doc).toMatchObject({ status: 'rejected', number: null });
    // No document waits now, but the stock isn't in: a close would leave it out for good.
    expect(await closable()).toBe('opening_incomplete');
    // A close while a commit is writing waits for it, then sees its document.
    const written = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const committing = run(importer, sheet, true, async () => { written.resolve(); await release.promise; });
    await written.promise;
    const early = close();
    const earlyPid = await early.pid;
    await expect.poll(() => waits(earlyPid)).toBe(1);
    release.resolve();
    expect(await committing).toMatchObject({ status: 'committed' });
    expect(await early.done).toBe('opening_pending');
    const second = await latest();

    // Its maker can't approve it, nor someone who'd see its values only as masks.
    expect(await code(decide({ ...importer, permissions: ['migration:approve', 'cost:read'] }, second.request?.id ?? '', 'approve', second.request?.hash)))
      .toBe('own_request');
    expect(await code(decide(who('blind'), second.request?.id ?? '', 'approve', second.request?.hash))).toBe('cost_hidden');
    // An item switched off since the import: its lines no longer fit, and nothing posts (auditor-2 on #553).
    await q('update radcore.items i set active = false from p where i.id = $1', [id('pad')]);
    expect(await code(decide(who('approver'), second.request?.id ?? '', 'approve', second.request?.hash))).toBe('opening_changed');
    expect((await latest()).doc?.status).toBe('draft');
    await q('update radcore.items i set active = true from p where i.id = $1', [id('pad')]);

    // Approved: posted as OB, dated the day before the cut-over, the stock at its agreed values in the OB batch.
    await decide(who('approver'), second.request?.id ?? '', 'approve', second.request?.hash);
    const posted = await latest();
    expect(posted.doc?.status).toBe('posted');
    expect(posted.doc?.number).toMatch(/^OB/);
    const { rows: positions } = await su().query<{ place: string; sku: string; qty: string; value: string; batch: string }>(`select l.code place,
      i.sku, sum(m.qty)::text qty, sum(m.value)::text value, min(b.batch_no) batch from radcore.stock_movements m
      join radcore.items i on i.id = m.item_id join radcore.locations l on l.id = m.location_id
      join radcore.stock_movement_batches mb on mb.movement_id = m.id join radcore.batches b on b.id = mb.batch_id
      where m.source_table = 'opening_balances' group by l.code, i.sku order by i.sku, l.code`);
    expect(positions).toEqual([
      { place: 'MU-A', sku: 'MU-BIKE', qty: '3.000', value: '120000.00', batch: posted.doc?.number },
      { place: 'MU-A', sku: 'MU-PAD', qty: '10.000', value: '1500.00', batch: posted.doc?.number },
      { place: 'MU-B', sku: 'MU-PAD', qty: '4.000', value: '600.00', batch: posted.doc?.number }]);
    const { rows: bikes } = await su().query<{ serial_no: string; chassis_no: string | null; cost: string }>(
      'select serial_no, chassis_no, cost::text from radcore.units where item_id = $1 order by serial_no', [id('bike')]);
    expect(bikes).toEqual([{ serial_no: 'S1', chassis_no: 'CH-1', cost: '45000.00' }, { serial_no: 'S2', chassis_no: 'CH-2', cost: '45000.00' },
      { serial_no: 'S3', chassis_no: 'CH-3', cost: '30000.00' }]);
    const { rows: entry } = await su().query<{ kind: string; business_date: string; account: string; debit: string; credit: string }>(`select e.kind,
      e.business_date::text, a.system_key account, sum(l.debit)::text debit, sum(l.credit)::text credit from radcore.journal_entries e
      join radcore.journal_lines l on l.entry_id = e.id join radcore.accounts a on a.id = l.account_id
      where e.source_table = 'opening_balances' group by e.kind, e.business_date, a.system_key order by a.system_key`);
    expect(entry).toEqual([
      { kind: 'opening', business_date: '2026-11-30', account: 'opening_equity', debit: '0.00', credit: '122100.00' },
      { kind: 'opening', business_date: '2026-11-30', account: 'stock', debit: '122100.00', credit: '0.00' }]);
    expect(await code(start(importer, await upload(HEADER), false))).toBe('opening_posted');
    // And the books check finds nothing wrong: Stock in Hand by item and place agrees with the stock (auditor-2 on #553).
    expect((await as(system, (ctx) => checkBooks(ctx, {}))).problems).toEqual([]);

    // Approved, so it can close. A commit queued before and started while the close is in flight waits for it, then is
    // refused: its settings, read as it began, still say open, but the lock it reads then doesn't.
    const accounts = await upload('Account,Debit,Credit\nCash,1.00,');
    const [startBalances, getBalances] = balances;
    const queue = async (commit: boolean) => (await as(importer, async (ctx) => startBalances?.service({ ...ctx, jobs: { send: async (_j: unknown, input: unknown) => {
      queued.set((input as { runId: string }).runId, input); } } }, { fileId: accounts, commit }, { before: undefined }) as Promise<{ id: string }>)).id;
    const dry = await queue(false);
    await work(importer, dry);
    expect(await result(importer, dry, getBalances)).toMatchObject({ status: 'checked', problems: [] });
    const late = await queue(true);
    // The other steps in (stand-ins: their own tests cover them), after the late commit was queued.
    await q(`insert into radcore.import_runs (step, file_id, commit, status, sha256, rows) select s, (select id from radcore.files limit 1), true,
      'committed', repeat('0', 64), 0 from p, unnest(array['accounts.vyapar-opening-balances', 'accounts.vyapar-open-documents', 'accounts.vyapar-tds']) s`);
    const closed = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const closing = close(async () => { closed.resolve(); await finish.promise; });
    await closed.promise;
    const jobPid = Promise.withResolvers<number>();
    const working = work(importer, late, { started: async (ctx) => { jobPid.resolve(await backend(ctx)); } });
    const waiting = await jobPid.promise;
    await expect.poll(() => waits(waiting)).toBe(1);
    finish.resolve();
    expect(await closing.done).toBe('ok');
    await working;
    const refused = await result(importer, late, getBalances);
    expect(refused.status).toBe('refused');
    expect(refused.problems[0]?.message).toContain('locked through 30-11-2026');
    expect((await su().query('select 1 from radcore.opening_balances where kind = $1', ['balances'])).rowCount).toBe(0);
  });
});
