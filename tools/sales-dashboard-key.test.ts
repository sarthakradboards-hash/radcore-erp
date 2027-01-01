// The sales by month dashboard has a key of its own (RAD-278: D-112): whoever saw sales keeps it, except Counter.
import { getSalesDashboard } from '@radcore/lib-sales/contract';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const superUrl = process.env['TEST_DATABASE_ADMIN_URL'] === undefined ? undefined : process.env['TEST_DATABASE_SUPERUSER_URL'];

describe.skipIf(!superUrl)('the sales dashboard’s key', () => {
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  afterAll(() => su.end());

  it('is what the route asks for', () => expect(getSalesDashboard.perm).toBe('sales:dashboard'));

  it.each(['role_grants', 'role_templates'] as const)('%s: every built-in role with sales:read holds it, but not Counter', async (table) => {
    const holders = async (permission: string) => (await su.query<{ role: string }>(`select role from radcore.${table}
      where permission = $1 and role in (select role from radcore.role_templates) order by role`, [permission])).rows.map((r) => r.role);
    expect(await holders('sales:dashboard')).toEqual((await holders('sales:read')).filter((r) => r !== 'counter'));
  });
});
