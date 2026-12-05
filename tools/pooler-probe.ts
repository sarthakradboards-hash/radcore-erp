// RAD-175: what a pooler (Supavisor, transaction mode on port 6543) does with the three things the api's connections rely on. Run by
// whoever holds the URL, with it in DATABASE_URL: `node tools/pooler-probe.ts`. It prints results only, never the URL, and changes nothing.
import pg from 'pg';

const url = process.env['DATABASE_URL'];
if (url === undefined) throw new Error('Set DATABASE_URL to the URL to probe');
const say = (what: string, ok: boolean, why = '') => console.log(`${ok ? 'ok     ' : 'FAILED '} ${what}${why === '' ? '' : `: ${why}`}`);
const open = async (startup: boolean) => {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000,
    ...(startup ? { statement_timeout: 7000, lock_timeout: 1500, idle_in_transaction_session_timeout: 9000 } : {}) });
  c.on('error', () => undefined);
  await c.connect();
  return c;
};
const attempt = async (what: string, fn: () => Promise<string | void>) => {
  try {
    say(what, true, (await fn()) ?? '');
  } catch (e) {
    say(what, false, e instanceof Error ? e.message : String(e));
  }
};

await attempt('connects with the timeouts as startup settings', async () => {
  const c = await open(true);
  const r = await c.query("select current_setting('statement_timeout') s, current_setting('lock_timeout') l");
  await c.end();
  return `statement_timeout ${String(r.rows[0].s)}, lock_timeout ${String(r.rows[0].l)} (7s and 1500ms if they arrived)`;
});
await attempt('sets them for one transaction and reads them back', async () => {
  const c = await open(false);
  await c.query('begin');
  await c.query("select set_config('statement_timeout', '7000', true), set_config('lock_timeout', '1500', true), set_config('idle_in_transaction_session_timeout', '9000', true)");
  const r = await c.query("select current_setting('statement_timeout') s, current_setting('lock_timeout') l, current_setting('idle_in_transaction_session_timeout') i");
  await c.query('commit');
  await c.end();
  return `${String(r.rows[0].s)}, ${String(r.rows[0].l)}, ${String(r.rows[0].i)}`;
});
await attempt('takes a transaction advisory lock', async () => {
  const c = await open(false);
  await c.query('begin');
  await c.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', ['probe']);
  await c.query('commit');
  await c.end();
});
await attempt('runs the same statement name from two clients', async () => {
  const [a, b] = await Promise.all([open(false), open(false)]);
  await a.query({ name: 'probe-one', text: 'select 1 as x' });
  await b.query({ name: 'probe-one', text: 'select 2 as x' });
  await Promise.all([a.end(), b.end()]);
});
