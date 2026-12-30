// RAD-277: the audit trail never shows a database name for a table or a column, and reads each number as what it is, by
// the database's own column types. Every audited table is read from the database, so a new one is covered.
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { columnName, kindOf, tableName } from '../apps/web/app/(app)/admin/audit/words.ts';

const url = process.env['TEST_DATABASE_URL'];
// numeric(18,2) is rupees, (18,6) a unit price, (9,6) a percentage (packages/db/src/columns.ts).
const KINDS: Record<string, string> = { '18,2': 'money', '18,6': 'price', '9,6': 'percent' };

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the audit words tests must run, not skip');
});

describe.skipIf(!url)('the audit trail\u2019s words for every audited table', () => {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  afterAll(() => pool.end());
  const columns = () => pool.query<{ t: string; c: string; type: string; size: string | null }>(`select a.table_name as t, c.column_name as c,
    c.data_type as type, c.numeric_precision || ',' || c.numeric_scale as size
    from radcore.v_audited_tables a join information_schema.columns c on c.table_schema = 'radcore' and c.table_name = a.table_name`);

  it('has a readable name for each table and column', async () => {
    const { rows } = await columns();
    expect(rows.length).toBeGreaterThan(500);
    const unreadable = rows.flatMap((r) => [tableName(r.t), columnName(r.c)]).filter((n) => n.includes('_') || !/^[A-Z]/.test(n));
    expect([...new Set(unreadable)]).toEqual([]);
  });

  it('writes a number as money, a price or a percentage exactly where its column is one', async () => {
    const { rows } = await columns();
    const wrong = rows.filter((r) => r.type === 'numeric' && (KINDS[r.size ?? ''] ?? null) !== kindOf(r.t, r.c))
      .map((r) => `${r.t}.${r.c} numeric(${r.size}) read as ${kindOf(r.t, r.c)}`);
    expect(wrong).toEqual([]);
  });
});
