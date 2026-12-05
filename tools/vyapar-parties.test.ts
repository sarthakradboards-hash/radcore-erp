// RAD-162 (M5-16; ADR-009 §14) on PostgreSQL 16: step 1 of moving from Vyapar, the parties, on made-up sheets (the
// repo is public: no real export, masked or not, is ever a fixture). A dry run lists every problem by row and column
// and writes nothing; a commit waits for a clean dry run, writes every party with its credit terms or none, and checks
// every row again, so a party added by hand since the dry run stops it. In a database of its own (RAD-79's
// freshDatabase), dropped when it ends: its commits are the real step's, which every later step waits for.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty, vyaparParties } from '@radcore/lib-accounts';
import { gstinCheckChar } from '@radcore/lib-common';
import { defineImport, defineImportJob, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const letters = (n: number) => [...randomBytes(n)].map((b) => String.fromCharCode(65 + (b % 26))).join('');
/** A made-up valid GSTIN in Karnataka (29), with its PAN. */
const gstin = () => {
  const first14 = `29${letters(3)}C${letters(1)}${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}${letters(1)}1Z`;
  return { gstin: first14 + gstinCheckChar(first14), pan: first14.slice(2, 12) };
};
const HEADER = 'Name,Type,GSTIN,PAN,State,Composition,Phone,Email,Address 1,Address 2,City,PIN,Credit Days,Credit Limit';

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the Vyapar parties tests must run, not skip');
});

describe.skipIf(!adminUrl)('the Vyapar parties step', { timeout: 120_000 }, () => {
  // The file's own database (RC-222: no shared `let` but this one, set once in beforeAll), as delivered-left's.
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void> } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const su = () => made(own.su);
  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    // The forced drop ends any connection still open (57P01), which is ours to expect; anything else is still thrown.
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  const [startRoute, getRoute] = defineImport(vyaparParties);
  const job = defineImportJob([vyaparParties]);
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
    await su().query(`with p as (select set_config('app.principal', 'system:test', true)) insert into radcore.files (id, kind, store_key, filename,
      content_type, size, status) select $1, 'import', $2, 'parties.csv', 'text/csv', $3, 'ready' from p`, [id, key, text.length]);
    return id;
  };
  const person = async (): Promise<Principal & { kind: 'user' }> => {
    const { rows } = await su().query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select $1, 'Importer', 'accounts' from p returning id`, [`importer.${randomUUID()}@example.com`]);
    return { kind: 'user', userId: rows[0]?.id ?? '', permissions: ['migration:write'] };
  };
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(made(own.db), WRITE, p, randomUUID(), fn);
  // Starts a run as the API would, then runs its job as the worker would.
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
  const partiesNamed = async (names: readonly string[]) => (await su().query<{ name: string; customer: boolean; supplier: boolean; gstin: string | null;
    phone: string | null; credit_days: number | null; credit_limit: string | null }>(`select name, customer, supplier, gstin, phone, credit_days,
    credit_limit from radcore.parties where name = any($1) order by name`, [names])).rows;

  it('lists every problem by row and column on a dry run and writes nothing', async () => {
    const me = await person();
    const [a, b] = [gstin(), gstin()];
    await as(me, async (ctx) => addParty(ctx, { name: 'Made-up Traders', kinds: ['customer'], gstin: null,
      pan: null, composition: false, stateCode: '29', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null }));
    // A title line above the header, as an export has. Row 3 is clean; then a type that isn't one, a GSTIN twice, a
    // state not the GSTIN's, a name already a party's, a credit limit below nothing, and a GSTIN that isn't one.
    const sheet = await upload(['Made-up party export', HEADER,
      `Made-up Motors,Customer,${a.gstin},${a.pan},29,No,98450 12345,,,,Bengaluru,560001,30,50000`,
      'Made-up Cousin,Cousin,,,29,,,,,,,,,',
      `Made-up Twin,Supplier,${a.gstin},,29,,,,,,,,,`,
      `Made-up Elsewhere,Supplier,${b.gstin},,27,,,,,,,,,`,
      'Made-up Traders,Customer,,,29,,,,,,,,,',
      'Made-up Lender,Customer,,,29,,,,,,,,,-5',
      'Made-up Typo,Customer,29ABC,,29,,,,,,,,,'].join('\n'));
    const dry = await run(me, sheet, false);
    expect(dry.status).toBe('refused');
    expect(dry.problems.map((p) => [p.row, p.column])).toEqual([[4, 'Type'], [8, 'Credit Limit'], [9, 'GSTIN']]);
    // Every cell reads, so the step's own checks run and find the rest.
    const read = await upload([HEADER, `Made-up Motors,Customer,${a.gstin},${a.pan},29,No,,,,,,,,`,
      `Made-up Twin,Supplier,${a.gstin},,29,,,,,,,,,`, `Made-up Elsewhere,Supplier,${b.gstin},,27,,,,,,,,,`,
      'Made-up Traders,Customer,,,29,,,,,,,,,'].join('\n'));
    expect((await run(me, read, false)).problems).toEqual([
      { row: 3, column: 'GSTIN', message: 'This GSTIN is on another row' },
      { row: 4, column: 'State', message: 'The state isn’t the GSTIN’s' },
      { row: 5, column: 'Name', message: 'A party already has this name' },
    ]);
    expect(await partiesNamed(['Made-up Motors', 'Made-up Twin', 'Made-up Elsewhere'])).toEqual([]);
  });

  it('commits a clean sheet after its dry run, every party with its credit terms, and refuses it twice', async () => {
    const me = await person();
    const a = gstin();
    const sheet = await upload([HEADER, `Made-up Scooters,"Customer, Supplier",${a.gstin},${a.pan},29,No,98450 12345,,Unit 4,,Bengaluru,560001,30,"50,000"`,
      'Made-up Walk-in,Dealer,,,29,,,,,,,,,'].join('\n'));
    expect(await code(start(me, sheet, true))).toBe('import_not_dry_run');
    expect(await run(me, sheet, false)).toMatchObject({ status: 'checked', rows: 2, problems: [] });
    expect(await partiesNamed(['Made-up Scooters'])).toEqual([]);
    expect(await run(me, sheet, true)).toMatchObject({ status: 'committed', rows: 2, problems: [] });
    const [scooters, dealer] = await partiesNamed(['Made-up Scooters', 'Made-up Walk-in']);
    expect(scooters).toMatchObject({ customer: true, supplier: true, gstin: a.gstin, credit_days: 30, credit_limit: '50000.00' });
    expect(scooters?.phone).toMatch(/9845012345$/);
    expect(dealer).toMatchObject({ customer: false, supplier: false, credit_days: null, credit_limit: null });
    expect(await code(start(me, sheet, true))).toBe('import_committed');
  });

  it('checks every row again at the commit: a party added by hand since the dry run stops it, and nothing is written', async () => {
    const me = await person();
    const a = gstin();
    const sheet = await upload([HEADER, 'Made-up First,Customer,,,29,,,,,,,,,', `Made-up Second,Customer,${a.gstin},${a.pan},29,,,,,,,,,`].join('\n'));
    expect(await run(me, sheet, false)).toMatchObject({ status: 'checked', problems: [] });
    await as(me, async (ctx) => addParty(ctx, { name: 'Made-up By Hand', kinds: ['customer'], gstin: a.gstin,
      pan: a.pan, composition: false, stateCode: '29', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null }));
    expect(await run(me, sheet, true)).toMatchObject({ status: 'refused', problems: [{ row: 3, column: 'GSTIN', message: 'A party already has this GSTIN' }] });
    expect(await partiesNamed(['Made-up First', 'Made-up Second'])).toEqual([]);
  });
});
