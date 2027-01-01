// RAD-278 (D-055, slice 1) on a real PostgreSQL, as the runtime login: a supplier, and no other party, becomes an agent on a
// percentage of up to 100 or a fixed amount; saving again changes the terms, and switching them off keeps them.
import { randomBytes, randomUUID } from 'node:crypto';
import { addParty } from '@radcore/lib-accounts';
import { moneyString } from '@radcore/lib-common';
import { AppError, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { listAgentsByName, saveAgentRate } from '@radcore/lib-sales';
import { saveAgent } from '@radcore/lib-sales/contract';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const OWNER: Principal = { kind: 'user', userId: randomUUID(), permissions: ['parties:write', 'agents:read', 'agents:write'], ownScope: [] };

describe.skipIf(!url || !superUrl)('agents', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const db = createDatabase(pool);
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, OWNER, randomUUID(), fn);
  const party = (kinds: ['customer'] | ['supplier']) => run((ctx) => addParty(ctx, { name: `Agent ${randomBytes(6).toString('hex')}`, kinds,
    gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null,
    pincode: null }));

  it('makes a supplier an agent, changes their terms and switches them off', async () => {
    const { id: customerId } = await party(['customer']);
    const { id: partyId } = await party(['supplier']);
    const terms = { partyId, basis: 'percent', figure: moneyString().parse('2.5'), active: true, version: null } as const;
    const version = async () => (await run(listAgentsByName)).items.find((a) => a.partyId === partyId)!.version;
    await expect(run((ctx) => saveAgentRate(ctx, { ...terms, partyId: customerId }))).rejects.toThrow(AppError);
    await run((ctx) => saveAgentRate(ctx, terms));
    const seen = await version();
    await run((ctx) => saveAgentRate(ctx, { ...terms, basis: 'fixed', figure: moneyString().parse('500'), active: false, version: seen }));
    // A page that showed the old terms, and one adding them again, are both refused.
    for (const old of [seen, null]) await expect(run((ctx) => saveAgentRate(ctx, { ...terms, version: old }))).rejects.toMatchObject({ code: 'version_changed' });
    expect((await run(listAgentsByName)).items.filter((a) => a.partyId === partyId)).toMatchObject([{ basis: 'fixed', figure: '500.00', active: false }]);
    // What an agent earns is pay: the audit log keeps that it changed, never the figure.
    const { rows } = await su.query<{ figure: unknown }>(`select changed->'figure' figure from radcore.audit_log
      where table_name = 'agents' and record_id = $1 and changed ? 'figure'`, [partyId]);
    const logged = JSON.stringify(rows);
    expect(logged).toContain('[redacted]');
    expect(logged).not.toMatch(/2\.5|500/);
  });

  it('refuses a figure of 0, and a percentage over 100', () => {
    const ok = (basis: string, figure: string) => saveAgent.input.safeParse({ partyId: randomUUID(), basis, figure, active: true, version: null }).success;
    expect([ok('percent', '0'), ok('percent', '101'), ok('percent', '100'), ok('fixed', '5000'), ok('fixed', 'x')]).toEqual([false, false, true, true, false]);
  });
});
