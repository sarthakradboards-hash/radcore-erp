// RAD-162 (M5-16; ADR-009 §14) on PostgreSQL 16: step 2 of moving from Vyapar, the items, on made-up sheets (the repo
// is public: no real export, masked or not, is ever a fixture). A dry run lists every problem by row and column and
// writes nothing; a commit adds each new category once (matched by name whatever its case or spacing), each item, and
// the sale prices as a draft of the default price list, never in force; and it checks every row again, so an item added
// by hand since the dry run stops it. In a database of its own (RAD-79's freshDatabase), dropped when it ends: its
// commits, its GST rate and its default price list are this file's alone.
import { randomUUID } from 'node:crypto';
import { addList, vyaparItems } from '@radcore/lib-sales';
import { addCategory, addItem } from '@radcore/lib-stock';
import { defineImport, defineImportJob, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const HEADER = 'SKU,Name,Category,HSN,GST Rate,Unit,Barcode,Serialised,Chassis,Purchase Price,Sale Price';

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the Vyapar items tests must run, not skip');
});

describe.skipIf(!adminUrl)('the Vyapar items step', { timeout: 120_000 }, () => {
  // The file's own database (RC-222: no shared `let` but this one, set once in beforeAll).
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void>; list?: string } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const su = () => made(own.su);
  const q = (text: string, values: unknown[] = []) =>
    su().query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const system: Principal = { kind: 'user', userId: randomUUID(), permissions: [] };
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(made(own.db), WRITE, p, randomUUID(), fn);

  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    // The forced drop ends any connection still open (57P01), which is ours to expect; anything else is still thrown.
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    // The parties step committed, as step 1 leaves it (its own tests are tools/vyapar-parties.test.ts's).
    const { rows: [file] } = await q(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'import', $1, 'parties.csv', 'text/csv', 10, 'ready' from p returning id`, [`import/${randomUUID()}`]);
    await q(`insert into radcore.import_runs (step, file_id, commit, status, sha256, rows) select 'accounts.vyapar-parties', $1, true,
      'committed', repeat('0', 64), 0 from p`, [file?.id]);
    // A made-up HSN chapter at 18%, a unit, a category already there, and the default price list.
    await q(`insert into radcore.gst_rates (hsn, effective_from, rate, source) select '9991', '2020-01-01', 18, 'Made-up test rate' from p`);
    await q(`insert into radcore.units_of_measure (code, name, decimals) select 'NOS', 'Numbers', 0 from p on conflict do nothing`);
    await as(system, (ctx) => addCategory(ctx, { name: 'Batteries' }));
    const { id } = await as(system, (ctx) => addList(ctx, { name: 'Made-up retail', taxInclusive: true }));
    own.list = id;
    await q(`insert into radcore.settings (key, value) select 'sales.default_price_list', to_json($1::text) from p`, [id]);
    // The cut-over on 1 Dec: rates are checked as at the day before, the opening balances' date.
    await q(`insert into radcore.settings (key, value) select 'accounts.cut_over_date', to_json('2026-12-01'::text) from p`);
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  const [startRoute, getRoute] = defineImport(vyaparItems);
  const job = defineImportJob([vyaparItems]);
  const stored = new Map<string, string>();
  const files: FileStore = {
    readFile: async (key) => new TextEncoder().encode(stored.get(key) ?? ''),
    putFile: async () => { throw new Error('not used here'); },
    downloadUrl: async () => '', viewUrl: async () => '', releaseStaged: async () => undefined, deleteStaged: async () => undefined, verifyUpload: async () => ({ size: 0, contentType: '' }),
    presignUpload: async () => ({ key: '', url: '', fields: {} }),
  };
  const upload = async (text: string) => {
    const id = randomUUID();
    const key = `import/${id}`;
    stored.set(key, text);
    await q(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status) select $1, 'import', $2, 'items.csv',
      'text/csv', $3, 'ready' from p`, [id, key, text.length]);
    return id;
  };
  const person = async (permissions = ['migration:write', 'cost:read']): Promise<Principal & { kind: 'user' }> => {
    const { rows } = await q(`insert into radcore.users (email, display_name, role) select $1, 'Importer', 'accounts' from p returning id`,
      [`importer.${randomUUID()}@example.com`]);
    return { kind: 'user', userId: (rows[0] as { id: string } | undefined)?.id ?? '', permissions };
  };
  const queued = new Map<string, unknown>();
  const start = (p: Principal, fileId: string, commit: boolean) =>
    as(p, async (ctx) => (await startRoute?.service({ ...ctx, jobs: { send: async (_j: unknown, input: unknown) => {
      queued.set((input as { runId: string }).runId, input); } } }, { fileId, commit }, { before: undefined })) as { id: string });
  const run = async (p: Principal & { kind: 'user' }, fileId: string, commit: boolean) => {
    const { id } = await start(p, fileId, commit);
    await job.handle({ input: queued.get(id), by: `user:${p.userId}` }, randomUUID(), {
      open: (principal, jobId, w, tx) => runInTransaction(made(own.db), tx ?? WRITE, principal, jobId, w, files),
      load: async () => p, alert: async () => undefined, files,
    });
    return as(p, async (ctx) => getRoute?.service(ctx, { id }, { before: undefined }) as Promise<{ status: string; rows: number | null;
      problems: { row: number; column: string; message: string }[] }>);
  };
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as { code?: string }).code ?? String(e));
  const itemsBySku = async (skus: readonly string[]) => (await su().query<{ sku: string; category: string; purchase_price: string | null;
    serialised: boolean; has_chassis: boolean; barcode: string | null }>(`select i.sku, c.name category, i.purchase_price, i.serialised, i.has_chassis,
    i.barcode from radcore.items i join radcore.item_categories c on c.id = i.category_id where i.sku = any($1) order by i.sku`, [skus])).rows;

  it('lists every problem by row and column on a dry run and writes nothing', async () => {
    const me = await person(['migration:write']);
    await as(system, async (ctx) => addItem(ctx, { sku: 'MU-TAKEN', name: 'Made-up taken', categoryId: (await addCategory(ctx, { name: `Taken ${randomUUID()}` })).id,
      hsn: '9991', unit: 'NOS', barcode: 'MU-BAR-1', serialised: false, hasChassis: false }));
    // A title line above the header, as an export has. Row 3 is clean; then a unit there isn't, an SKU already an
    // item's, the clean row's SKU again, a chassis on an item that isn't serialised, a rate not RadCore's, an HSN with no
    // rate, a purchase price for someone who can't see costs, a barcode already an item's, and a price below nothing.
    const sheet = await upload(['Made-up item export', HEADER,
      'MU-1,Made-up scooter,Scooters,99910000,18,NOS,,Yes,Yes,,',
      'MU-2,Made-up helmet,Helmets,999100,18,ZZZ,,No,No,,',
      'MU-TAKEN,Made-up twin,Helmets,9991,18,NOS,,No,No,,',
      'mu-1,Made-up again,Helmets,9991,18,NOS,,No,No,,',
      'MU-3,Made-up cart,Carts,9991,18,NOS,,No,Yes,,',
      'MU-4,Made-up mat,Mats,9991,12%,NOS,,No,No,,',
      'MU-5,Made-up lamp,Lamps,1234,18,NOS,,No,No,,',
      'MU-6,Made-up horn,Horns,9991,18,NOS,,No,No,250,',
      'MU-7,Made-up bell,Bells,9991,18,NOS,mu-bar-1,No,No,,',
      'MU-8,Made-up seat,Seats,9991,18,NOS,,No,No,,-5'].join('\n'));
    const dry = await run(me, sheet, false);
    expect(dry.status).toBe('refused');
    // A cell that doesn't read is refused before the step's own checks: the price below nothing.
    expect(dry.problems.map((p) => [p.row, p.column])).toEqual([[12, 'Sale Price']]);
    const read = await upload([HEADER, ...['MU-1,Made-up scooter,Scooters,99910000,18,NOS,,Yes,Yes,,',
      'MU-2,Made-up helmet,Helmets,999100,18,ZZZ,,No,No,,', 'MU-TAKEN,Made-up twin,Helmets,9991,18,NOS,,No,No,,',
      'mu-1,Made-up again,Helmets,9991,18,NOS,,No,No,,', 'MU-3,Made-up cart,Carts,9991,18,NOS,,No,Yes,,',
      'MU-4,Made-up mat,Mats,9991,12%,NOS,,No,No,,', 'MU-5,Made-up lamp,Lamps,1234,18,NOS,,No,No,,',
      'MU-6,Made-up horn,Horns,9991,18,NOS,,No,No,250,', 'MU-7,Made-up bell,Bells,9991,18,NOS,mu-bar-1,No,No,,']].join('\n'));
    expect((await run(me, read, false)).problems).toEqual([
      { row: 3, column: 'Unit', message: 'There’s no unit ZZZ: use one from the units list' },
      { row: 4, column: 'SKU', message: 'An item already has this SKU' },
      { row: 5, column: 'SKU', message: 'This SKU is on another row' },
      { row: 6, column: 'Chassis', message: 'Only a serialised item can have a chassis number' },
      { row: 7, column: 'GST Rate', message: 'RadCore’s GST rate for HSN 9991 is 18%, not 12%' },
      { row: 8, column: 'HSN', message: 'No GST rate covers HSN 1234 on 2026-11-30: add it on the GST rates screen first' },
      { row: 9, column: 'Purchase Price', message: 'Setting a purchase price needs cost:read: leave it blank, or ask someone who can see costs' },
      { row: 10, column: 'Barcode', message: 'An item already has this barcode' },
    ]);
    expect(await itemsBySku(['MU-1', 'MU-2'])).toEqual([]);
  });

  it('commits a clean sheet after its dry run: categories once whatever their case, items, and sale prices as a draft', async () => {
    const me = await person();
    const sheet = await upload([HEADER,
      'MU-10,Made-up scooter,Scooters,9991,18,NOS,MU-BAR-10,Yes,Yes,"52,000.50","65,000"',
      'MU-11,Made-up scooter two, scooters ,9991,18%,nos,,Yes,No,,',
      'MU-12,Made-up battery,BATTERIES,999100,18,NOS,,No,No,3200,4100.75'].join('\n'));
    expect(await code(start(me, sheet, true))).toBe('import_not_dry_run');
    expect(await run(me, sheet, false)).toMatchObject({ status: 'checked', rows: 3, problems: [] });
    expect(await itemsBySku(['MU-10'])).toEqual([]);
    expect(await run(me, sheet, true)).toMatchObject({ status: 'committed', rows: 3, problems: [] });
    expect(await itemsBySku(['MU-10', 'MU-11', 'MU-12'])).toEqual([
      { sku: 'MU-10', category: 'Scooters', purchase_price: '52000.500000', serialised: true, has_chassis: true, barcode: 'MU-BAR-10' },
      { sku: 'MU-11', category: 'Scooters', purchase_price: null, serialised: true, has_chassis: false, barcode: null },
      { sku: 'MU-12', category: 'Batteries', purchase_price: '3200.000000', serialised: false, has_chassis: false, barcode: null },
    ]);
    expect((await su().query<{ n: number }>("select count(*)::int n from radcore.item_categories where lower(name) in ('scooters', 'batteries')"))
      .rows[0]?.n).toBe(2);
    // The prices are in the list's draft, not in force: the prices approval puts them there.
    const { rows: prices } = await su().query<{ sku: string; rate: string; in_force_from: string | null }>(`select i.sku, r.rate, v.in_force_from
      from radcore.price_list_rates r join radcore.price_list_versions v on v.id = r.version_id join radcore.items i on i.id = r.item_id
      where v.price_list_id = $1 order by i.sku`, [own.list]);
    expect(prices).toEqual([{ sku: 'MU-10', rate: '65000.000000', in_force_from: null }, { sku: 'MU-12', rate: '4100.750000', in_force_from: null }]);
    expect(await code(start(me, sheet, true))).toBe('import_committed');
  });

  it('finds a category by the database’s own key, a no-break space and another case included (auditor-2 on #544)', async () => {
    const me = await person();
    const name = `Made-up Tools ${randomUUID().slice(0, 8)}`;
    const { id: tools } = await as(system, (ctx) => addCategory(ctx, { name }));
    const sheet = await upload([HEADER, `MU-30,Made-up spanner,${name.toLowerCase()},9991,18,NOS,,No,No,,`,
      `MU-31,Made-up wrench,${name.toUpperCase()},9991,18,NOS,,No,No,,`].join('\n'));
    expect(await run(me, sheet, false)).toMatchObject({ status: 'checked', problems: [] });
    expect(await run(me, sheet, true)).toMatchObject({ status: 'committed', problems: [] });
    const { rows } = await su().query<{ category_id: string }>("select category_id from radcore.items where sku in ('MU-30', 'MU-31')");
    expect(rows.map((r) => r.category_id)).toEqual([tools, tools]);
    expect((await su().query<{ name: string }>('select name from radcore.item_categories where id = $1', [tools])).rows[0]?.name).toBe(name);
  });

  it('checks every row again at the commit: an item added by hand since the dry run stops it, and nothing is written', async () => {
    const me = await person();
    const sheet = await upload([HEADER, 'MU-20,Made-up first,Firsts,9991,18,NOS,,No,No,,', 'MU-21,Made-up second,Firsts,9991,18,NOS,,No,No,,'].join('\n'));
    expect(await run(me, sheet, false)).toMatchObject({ status: 'checked', problems: [] });
    await as(system, async (ctx) => addItem(ctx, { sku: 'MU-21', name: 'By hand', categoryId: (await addCategory(ctx, { name: `Hand ${randomUUID()}` })).id,
      hsn: '9991', unit: 'NOS', barcode: null, serialised: false, hasChassis: false }));
    expect(await run(me, sheet, true)).toMatchObject({ status: 'refused', problems: [{ row: 3, column: 'SKU', message: 'An item already has this SKU' }] });
    expect(await itemsBySku(['MU-20'])).toEqual([]);
  });
});
