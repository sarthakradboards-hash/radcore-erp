// RAD-175: the test copy's sample data seeds on PostgreSQL 16 through the real services, leaves the books check clean
// (the seed throws otherwise), marks the database, and a second run does nothing. In a database of its own: the seed
// needs an empty one, and its number series and filed state would meet every other file's.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAMPLE_DOMAIN, SAMPLE_MARKER, seedSampleData } from './sample-data.ts';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the sample-data test must run, not skip');
});

describe.skipIf(!adminUrl)('the sample data', { timeout: 180_000 }, () => {
  const own: { db?: Awaited<ReturnType<typeof freshDatabase>>; su?: pg.Pool } = {};
  beforeAll(async () => {
    own.db = await freshDatabase(adminUrl ?? '');
    own.su = new pg.Pool({ connectionString: own.db.superUrl, max: 1 });
  }, 120_000);
  afterAll(async () => {
    await own.su?.end();
    await own.db?.drop();
  }, 120_000);

  it('seeds a month of buying, selling and expenses with the books clean, marks the database, and then does nothing', async () => {
    const urls = { appUrl: own.db?.appUrl ?? '', ownerUrl: own.db?.ownerUrl ?? '', password: 'sample-password-for-this-test-only' };
    const seeded = await seedSampleData(urls);
    if (seeded === 'already') throw new Error('a fresh database has no marker');
    expect(seeded.month).toBe('2026-10');
    expect(seeded.people.map((p) => p.email)).toContain(`owner@${SAMPLE_DOMAIN}`);
    const count = async (sql: string) => Number((await own.su?.query<{ n: string }>(sql))?.rows[0]?.n);
    expect([
      await count("select count(*) n from radcore.invoices where status = 'posted'"),
      await count("select count(*) n from radcore.purchase_bills where status = 'posted'"),
      await count("select count(*) n from radcore.expenses where status = 'posted'"),
      await count('select count(*) n from radcore.payments'),
      await count(`select count(*) n from radcore.settings where key = '${SAMPLE_MARKER}'`),
    ]).toEqual([3, 2, 2, 4, 1]);
    expect(await seedSampleData(urls)).toBe('already');
  });
});
