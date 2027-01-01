// D-106 (RAD-278): a manual journal waits for a second person. The Owner's own posts at once; Accounts never approve
// their own. Dated in 2031-32, a year no other test file posts in.
import { randomUUID } from 'node:crypto';
import { journalEntryById, manualJournalSpec, openFinancialYear, postManual } from '@radcore/lib-accounts';
import type { Money } from '@radcore/lib-common';
import { AppError, decideApproval, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const write = { readOnly: false, isolation: 'read committed' } as const;
const DAY = '2031-05-10';

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the journal approval tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('a manual journal waits for a second person (D-106)', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const admin = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  const as = (p: Principal) => <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, write, p, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const people: Record<string, Principal> = {};
  const m = (s: string) => s as Money;
  const accountOf = async (system: string) =>
    (await pool.query<{ id: string }>('select id from radcore.accounts where system_key = $1', [system])).rows[0]?.id ?? '';
  const ask = async (role: string, debit = 'round_off') => {
    const [dr, cr] = [await accountOf(debit), await accountOf('bank')];
    return as(people[role]!)((ctx) => postManual(ctx, { businessDate: DAY, reason: 'Made-up charge',
      lines: [{ accountId: dr, debit: m('25.00') }, { accountId: cr, credit: m('25.00') }] }));
  };
  const approve = async (role: string, journal: string) => {
    const { rows: [r] } = await admin.query<{ id: string; version_digest: string }>(
      `select id, version_digest from radcore.approvals where record_id = $1 and decided_at is null`, [journal]);
    return code(as(people[role]!)((ctx) => decideApproval(ctx, manualJournalSpec, r!.id, { decision: 'approve', versionHash: r!.version_digest })));
  };

  beforeAll(async () => {
    for (const role of ['owner', 'admin', 'accounts']) {
      const { rows: [u] } = await admin.query<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
        insert into radcore.users (email, display_name, role) select $1, $2, $3 from p returning id`, [`${randomUUID()}@example.test`, role, role]);
      people[role] = { kind: 'user', userId: u!.id, permissions: ['journal:read', 'journal:post', 'journal:approve'] };
    }
    await as({ kind: 'system', name: 'test', permissions: [] })((ctx) => openFinancialYear(ctx, DAY));
  });
  afterAll(async () => {
    await pool.end();
    await admin.end();
  });

  it('grants journal:approve to admin, owner and accounts, in each role and its template', async () => {
    for (const table of ['role_grants', 'role_templates']) {
      const { rows } = await admin.query<{ role: string }>(`select role from radcore.${table} where permission = 'journal:approve'
        and role in (select role from radcore.role_templates) order by role`);
      expect(rows.map((r) => r.role), table).toEqual(['accounts', 'admin', 'owner']);
    }
  });

  it('holds Accounts’ journal until someone else approves it, then posts it under the same id', async () => {
    const asked = await ask('accounts');
    expect(asked).toMatchObject({ status: 'pending_approval', number: null });
    expect((await pool.query('select 1 from radcore.journal_entries where id = $1', [asked.id])).rowCount).toBe(0);
    expect(await approve('accounts', asked.id)).toBe('own_request');
    expect(await approve('admin', asked.id)).toBe('ok');
    expect(await as(people['admin']!)((ctx) => journalEntryById(ctx, { id: asked.id }))).toMatchObject({ kind: 'manual', total: '25.00' });
  });

  it('posts the Owner’s own at once', async () => {
    expect(await ask('owner')).toMatchObject({ status: 'posted', number: expect.stringMatching(/^JV\//) });
  });

  it('refuses a wrong journal when it is asked, not at approval', async () => {
    expect(await code(ask('accounts', 'output_cgst'))).toBe('control_account');
  });
});
