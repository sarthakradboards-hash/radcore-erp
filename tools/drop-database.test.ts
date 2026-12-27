// RAD-49: `pool.end()` resolves before the server's backends have gone, so a `drop database … with (force)` right after it
// could kill one still closing, and its client raised an unhandled 57P01 (seen in bootstrap.test.ts and test-copy.test.ts on
// CI). pg-pool's end() resolves as soon as it has called client.end() on each client, not when they are closed. Here each
// client's end is made slow, which is that race on demand; dropDatabase must wait for the backends instead of killing them.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { dropDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
// DROP_WAIT_MS=0 switches the wait off: the race, red (RAD-49).

describe.skipIf(!adminUrl)('dropDatabase', { timeout: 120_000 }, () => {
  it('drops a database straight after its pool ended, with no connection error raised', async () => {
    const raised: unknown[] = [];
    const note = (e: unknown) => raised.push(e);
    process.on('uncaughtException', note);
    try {
      const admin = new pg.Client({ connectionString: adminUrl });
      await admin.connect();
      for (let i = 0; i < 5; i++) {
        const name = `radcore_drop_${randomBytes(8).toString('hex')}`;
        await admin.query(`create database ${name}`);
        const url = new URL(adminUrl ?? '');
        url.pathname = `/${name}`;
        const pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
        pool.on('connect', (c) => { const end = c.end.bind(c) as (cb?: () => void) => void; c.end = ((cb?: () => void) => { void admin.query('select pg_sleep(0.3)').then(() => end(cb)); }) as typeof c.end; });
        await Promise.all(Array.from({ length: 6 }, () => pool.query('select 1')));
        await pool.end();
        await dropDatabase(adminUrl ?? '', name, Number(process.env['DROP_WAIT_MS'] ?? 5000));
      }
      await admin.query('select pg_sleep(0.2)'); // a database sleep, so the killed clients' errors have arrived
      await admin.end();
    } finally {
      process.off('uncaughtException', note);
    }
    expect(raised.map((e) => (e as { code?: string }).code ?? String(e))).toEqual([]);
  });
});
