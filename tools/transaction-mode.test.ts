// RAD-175: a pooler in transaction mode drops a connection's startup settings, so each transaction sets the process's own three
// timeouts for itself. A pool with no startup settings stands in for it.
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { openTransaction, TIMEOUT_DEFAULTS } from '../packages/db/src/schema.ts';
import { rawOf } from '../packages/db/src/tx.ts';
import { createDatabase } from '../packages/lib-platform/src/db/client.ts';

const url = process.env['TEST_DATABASE_URL'];

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the transaction-mode test must run, not skip');
});

describe.skipIf(!url)('a transaction on a connection with no startup settings', () => {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  afterAll(() => pool.end());

  it('has the process\'s timeouts, and a contract\'s own statement timeout over them', async () => {
    TIMEOUT_DEFAULTS.set(pool, { statementMs: 7000, lockMs: 1500, idleTxMs: 9000 });
    const db = createDatabase(pool);
    const read = (statementTimeoutMs?: number) => openTransaction(db, { readOnly: true, isolation: 'read committed', statementTimeoutMs },
      { principal: 'system:test', requestId: 'r' }, async (tx) => {
        const r = await rawOf(tx).execute(sql`select current_setting('statement_timeout') s, current_setting('lock_timeout') l,
          current_setting('idle_in_transaction_session_timeout') i`);
        return (r as unknown as { rows: { s: string; l: string; i: string }[] }).rows[0];
      });
    expect(await read()).toEqual({ s: '7s', l: '1500ms', i: '9s' });
    expect((await read(3000))?.s).toBe('3s');
    // Local to its transaction: the next one on the same connection starts from the process's again.
    expect((await read())?.s).toBe('7s');
  });
});
