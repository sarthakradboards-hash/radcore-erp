// The decided role rules (RAD-278: D-011, D-111, D-113): what the built-in roles start with, and what a new install and a
// role's reset give them.
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_ADMIN_URL'] === undefined ? undefined : process.env['DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];

describe.skipIf(!url || !superUrl)('the built-in roles’ starting keys', () => {
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  afterAll(() => su.end());

  const holders = async (table: 'role_grants' | 'role_templates', permission: string) => (await su.query<{ role: string }>(
    `select role from radcore.${table} where permission = $1 order by role`, [permission])).rows.map((r) => r.role);

  it.each(['role_grants', 'role_templates'] as const)('%s: sales delivers and bills, the service manager rings customers, Accounts buy', async (table) => {
    expect(await holders(table, 'invoices:write')).toContain('sales');
    expect(await holders(table, 'deliveries:write')).toContain('sales');
    expect(await holders(table, 'parties:contact')).toContain('service_head');
    expect(await holders(table, 'purchasing:write')).toEqual(['accounts', 'admin', 'owner']);
    expect(await holders(table, 'cost:read')).toEqual(['accounts', 'admin', 'owner']);
  });
});
