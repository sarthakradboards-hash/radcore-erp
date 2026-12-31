// RAD-277: migration 0204 takes our CA-nn codes out of the seeded texts, and out of nothing a person edited.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const statements = readFileSync(new URL('../packages/db/migrations/0204_ca_codes.sql', import.meta.url), 'utf8')
  .split('--> statement-breakpoint');

it.runIf(process.env['CI'] && !superUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_SUPERUSER_URL is not set: in CI the CA code test must run, not skip');
});

describe.skipIf(!superUrl)('the CA codes leave the seeded texts', () => {
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  afterAll(() => su.end());
  // The database is shared with every other test file, so only the rows the migrations seeded are read or changed.
  const SEEDED = "created_by = 'system:migrate'";
  // ctid moves with every update, so an unchanged one says the row was not written at all (updated_at is the transaction's).
  const rows = async (client: pg.PoolClient) => (await client.query(
    `SELECT 'rcm' AS t, note AS text, NULL AS source, rate_row.ctid::text AS at, to_jsonb(rate_row) - 'note' - 'updated_at' - 'updated_by' AS rest
       FROM radcore.rcm_rules rate_row WHERE ${SEEDED}
     UNION ALL SELECT 'tds', note, source, r.ctid::text, to_jsonb(r) - 'note' - 'source' - 'updated_at' - 'updated_by'
       FROM radcore.tds_rates r WHERE ${SEEDED} ORDER BY 1, rest`)).rows as { text: string | null; source: string | null; at: string; rest: unknown }[];

  it('has no code left after the migrations, and leaves an edited row as it was', async () => {
    const client = await su.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.principal', 'system:test', true)");
      // A rate another file left, with no note.
      await client.query(`INSERT INTO radcore.tds_rates (section_id, effective_from, rate, rate_no_pan, yearly_limit, source)
        SELECT id, '1999-01-01', 10, 20, 10000, 'Left by another test (CA-18)' FROM radcore.tds_sections LIMIT 1`);
      expect((await rows(client)).filter((r) => /CA-\d/.test(`${r.text} ${r.source}`))).toEqual([]);
      // As an install seeded before this: one rule and one rent rate as seeded, one of each edited by a person.
      await client.query(`UPDATE radcore.rcm_rules SET note = 'Sponsorship services (CA-06)' WHERE prefix = '998397' AND ${SEEDED}`);
      await client.query(`UPDATE radcore.rcm_rules SET note = 'Legal fees (CA-06), checked' WHERE prefix = '99821' AND ${SEEDED}`);
      await client.query(`UPDATE radcore.tds_rates SET note = 'Rent over 50,000 a month, billed by the month (CA-18 confirms)',
        source = 'Finance Act 2025; Income-tax Act 2025 s.393 (CA-18)' WHERE note LIKE 'Rent over%' AND ${SEEDED}`);
      await client.query(`UPDATE radcore.tds_rates SET source = 'Our CA (CA-18)', note = 'Edited (CA-18 confirms)' WHERE rate = 10 AND yearly_limit = 10000 AND ${SEEDED}`);
      // And one of the two rent rates the CA has since confirmed.
      await client.query(`UPDATE radcore.tds_rates SET confirmed = true WHERE ctid = (SELECT max(ctid) FROM radcore.tds_rates WHERE note LIKE 'Rent over%' AND ${SEEDED})`);
      const before = await rows(client);
      for (const statement of statements) await client.query(statement);
      const after = await rows(client);
      expect(after.map((r) => r.rest)).toEqual(before.map((r) => r.rest));
      const edited = (all: typeof before) => all.filter((r) => /Legal fees|Edited/.test(r.text ?? ''));
      expect(edited(after)).toEqual(edited(before));
      expect(edited(after)).toHaveLength(2);
      expect(after.map((r) => r.text)).toContain('Sponsorship services');
      expect(after.map((r) => r.text).filter((text) => text?.startsWith('Rent over')).toSorted()).toEqual([
        'Rent over 50,000 a month, billed by the month', 'Rent over 50,000 a month, billed by the month (to be confirmed by your CA)']);
      expect(after.filter((r) => r.source?.endsWith('(CA-18)'))).toEqual(edited(before).filter((r) => r.source !== null));
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
