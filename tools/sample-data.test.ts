// RAD-175: the test copy's sample data seeds on PostgreSQL 16 through the real services, leaves the books check clean
// (the seed throws otherwise), marks the database, and a second run does nothing. In a database of its own: the seed
// needs an empty one, and its number series and filed state would meet every other file's.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../packages/lib-platform/src/permissions.ts';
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

  it('finishes after a run that failed part-way, seeding a month with the books clean, marks the database, then does nothing', async () => {
    const urls = { appUrl: own.db?.appUrl ?? '', ownerUrl: own.db?.ownerUrl ?? '', password: 'sample-password-for-this-test-only' };
    const count = async (sql: string) => Number((await own.su?.query<{ n: string }>(sql))?.rows[0]?.n);
    // A first run whose app login can't connect: the people are committed, nothing else (the Supabase run, RAD-175).
    await expect(seedSampleData({ ...urls, appUrl: 'postgres://radcore_app@127.0.0.1:1/nowhere' })).rejects.toThrow();
    const people = "select count(*) n from radcore.users where email like '%@sample.radcore.test'";
    expect([await count(people) > 0, await count('select count(*) n from radcore.parties where system_key is null')]).toEqual([true, 0]);
    const before = await count(people);

    const seeded = await seedSampleData(urls);
    if (seeded === 'already') throw new Error('a part-done run leaves no marker');
    expect(seeded.month).toBe('2026-10');
    expect(seeded.people.map((p) => p.email)).toContain(`owner@${SAMPLE_DOMAIN}`);
    expect(await count(people)).toBe(before); // taken over, not doubled
    const devHoldsAll = async () => {
      const q = await own.su?.query<{ permission: string }>(`select g.permission from radcore.users u
        join radcore.role_grants g on g.role = u.role where u.email = 'dev@${SAMPLE_DOMAIN}' and u.status = 'active'`);
      expect(q?.rows.map((r) => r.permission)).toEqual(expect.arrayContaining(PERMISSIONS.map((p) => p.key)));
    };
    await devHoldsAll(); // newly made
    expect([
      await count("select count(*) n from radcore.invoices where status = 'posted'"),
      await count("select count(*) n from radcore.purchase_bills where status = 'posted'"),
      await count("select count(*) n from radcore.expenses where status = 'posted'"),
      await count('select count(*) n from radcore.payments'),
      await count(`select count(*) n from radcore.settings where key = '${SAMPLE_MARKER}'`),
      // The workshop's KingSong catalog (RAD-190): 6 models, 174 parts, every part fitting at least one model.
      await count('select count(*) n from radcore.service_models'),
      await count('select count(*) n from radcore.service_parts'),
      await count('select count(*) n from radcore.service_parts p where not exists (select 1 from radcore.service_part_fits f where f.part_id = p.item_id)'),
    ]).toEqual([3, 2, 2, 4, 1, 6, 174, 0]);
    // Authenticators enrolled since: the next run (a redeploy) clears the sample people's, though it seeds nothing;
    // dev@'s and a non-sample person's stay.
    await own.su?.query(`begin; select set_config('app.principal', 'test', true);
      insert into radcore.users (email, display_name, password_hash, password_set_at, status, role)
        select 'someone@example.test', 'Someone', password_hash, now(), 'active', 'owner' from radcore.users where email = 'owner@${SAMPLE_DOMAIN}';
      insert into radcore.second_factors (user_id, secret, secret_key_id, confirmed_at)
        select id, 'x', 'k', now() from radcore.users where email in ('owner@${SAMPLE_DOMAIN}', 'dev@${SAMPLE_DOMAIN}', 'someone@example.test'); commit`);
    // A copy made before has dev@ as the owner, which lacks some keys: the next run moves it to admin.
    await own.su?.query(`begin; select set_config('app.principal', 'test', true);
      update radcore.users set role = 'owner', role_since = null where email = 'dev@${SAMPLE_DOMAIN}'; commit`);
    const factors = "select coalesce(string_agg(u.email, ',' order by u.email), '') e from radcore.second_factors f join radcore.users u on u.id = f.user_id";
    const enrolled = async () => (await own.su?.query<{ e: string }>(factors))?.rows[0]?.e;
    expect(await enrolled()).toBe(`dev@${SAMPLE_DOMAIN},owner@${SAMPLE_DOMAIN},someone@example.test`);
    expect(await seedSampleData(urls)).toBe('already');
    expect(await enrolled()).toBe(`dev@${SAMPLE_DOMAIN},someone@example.test`);
    await devHoldsAll(); // and when it already existed as the owner
    expect(await count(`select count(*) n from radcore.users where email = 'dev@${SAMPLE_DOMAIN}' and role_since is not null`)).toBe(1);
  });
});
