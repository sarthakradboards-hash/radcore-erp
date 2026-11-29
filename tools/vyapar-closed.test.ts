// RAD-162 (M5-16; ADR-009 §14; RC-038, GL-063) on PostgreSQL 16: the opening import closed after use. Once the tie-out
// is signed, someone holding migration:approve closes it: the period lock moves to at least the day before the
// cut-over, every import step answers opening_closed from then on, and nothing reopens it (the settings screen has no
// such setting, and closing again is refused). In a database of its own (RAD-79's freshDatabase): closing is for good.
import { randomUUID } from 'node:crypto';
import { closeOpening, openFinancialYear, periodState, vyaparParties } from '@radcore/lib-accounts';
import { changeSetting, defineImport, Settings, type Ctx, type ModuleImport, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { vyaparItems } from '@radcore/lib-sales';
import { vyaparOpeningBalances, vyaparOpeningStock } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_SETTINGS } from '../apps/api/src/catalogue.ts';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the closed-after-use tests must run, not skip');
});

describe.skipIf(!adminUrl)('the opening import, closed after use', { timeout: 120_000 }, () => {
  // The file's own database (RC-222: no shared `let` but this one, set once in beforeAll).
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void>; fileId?: string } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const q = (text: string, values: unknown[] = []) => made(own.su).query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const approver: Principal = { kind: 'user', userId: randomUUID(), permissions: ['migration:approve', 'migration:write', 'settings:write'] };
  const as = <R>(fn: (ctx: Ctx) => Promise<R>, settings?: Settings) =>
    runInTransaction(made(own.db), WRITE, approver, randomUUID(), (ctx) => fn(settings === undefined ? ctx : { ...ctx, settings }));
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as { code?: string }).code ?? String(e));

  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    // The forced drop ends any connection still open (57P01), which is ours to expect; anything else is still thrown.
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    await as((ctx) => openFinancialYear(ctx, '2026-10-01'));
    // Cut over on 1 Nov 2026, so the day before (31 Oct) is past whenever this runs.
    await q(`insert into radcore.settings (key, value) select 'accounts.cut_over_date', to_json('2026-11-01'::text) from p`);
    const { rows: [file] } = await q(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'import', $1, 'any.csv', 'text/csv', 10, 'ready' from p returning id`, [`import/${randomUUID()}`]);
    own.fileId = (file as { id: string } | undefined)?.id ?? '';
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  const start = (step: ModuleImport) => as(async (ctx) => {
    const [route] = defineImport(step);
    return route?.service({ ...ctx, jobs: { send: async () => undefined } }, { fileId: made(own.fileId), commit: false }, { before: undefined });
  });

  it('closes once, locks the period through the day before the cut-over, and refuses every import step after', async () => {
    // Not before a cut-over date, nor before the cut-over itself.
    expect(await code(as((ctx) => closeOpening(ctx), new Settings([])))).toBe('cut_over_not_set');
    expect(await code(as((ctx) => closeOpening(ctx), new Settings([{ key: 'accounts.cut_over_date', value: '2099-01-01' }])))).toBe('lock_in_future');
    // Open until then: a step starts (the parties step has no step before it).
    expect(await code(start(vyaparParties))).toBe('ok');

    const closed = await as((ctx) => closeOpening(ctx));
    expect(closed.lockedThrough).toBe('2026-10-31');
    expect(closed.closedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await as((ctx) => periodState(ctx))).lockedThrough).toBe('2026-10-31');

    // Every step answers opening_closed, a dry run as much as a commit would.
    for (const step of [vyaparParties, vyaparItems, vyaparOpeningStock, vyaparOpeningBalances]) expect(await code(start(step)), step.step).toBe('opening_closed');
    // Nothing reopens it: closing again is refused, and the settings screen has no such setting to clear.
    expect(await code(as((ctx) => closeOpening(ctx)))).toBe('opening_closed');
    expect(await code(as((ctx) => changeSetting(ctx, API_SETTINGS, { key: 'accounts.opening_closed_on', value: null, reason: 'Reopen the import' })))).toBe('not_found');
  });
});
