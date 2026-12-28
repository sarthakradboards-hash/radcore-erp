// The parallel month's upload and compare for its database tests (RAD-167): the day's six made-up exports uploaded, the
// compare queued and its job run, as the routes and the worker do them.
import { randomUUID } from 'node:crypto';
import { compareDayNow, markDayRefused, readDayFiles, reconcileDay, reconcileDayContract } from '@radcore/lib-accounts';
import { defineJob, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import type pg from 'pg';

export const WRITE = { readOnly: false, isolation: 'read committed' } as const;
export type DayFiles = Record<'sales' | 'purchases' | 'daybook' | 'parties' | 'balances' | 'stock', string>;
type User = Principal & { kind: 'user' };

/** `pool` is the app's, `su` the superuser's; `me` the person who compares. */
export function compareHarness(pool: pg.Pool, su: pg.Pool, me: () => User) {
  const db = createDatabase(pool);
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = me()) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const stored = new Map<string, string>();
  const store: FileStore = {
    readFile: async (key) => new TextEncoder().encode(stored.get(key) ?? ''),
    putFile: async () => { throw new Error('not used here'); },
    downloadUrl: async () => '', viewUrl: async () => '', releaseStaged: async () => undefined, deleteStaged: async () => undefined,
    verifyUpload: async () => ({ size: 0, contentType: '' }), presignUpload: async () => ({ key: '', url: '', fields: {} }),
  };
  const upload = async (text: string) => {
    const id = randomUUID();
    const key = `import/${id}`;
    stored.set(key, text);
    await su.query(`with p as (select set_config('app.principal', 'system:test', true)) insert into radcore.files (id, kind, store_key,
      filename, content_type, size, status) select $1, 'import', $2, 'day.csv', 'text/csv', $3, 'ready' from p`, [id, key, text.length]);
    return id;
  };
  /** Uploads the day's six files, queues the compare and returns the job's input. */
  const queue = async (date: string, files: DayFiles) => {
    const ids = { sales: await upload(files.sales), purchases: await upload(files.purchases), daybook: await upload(files.daybook),
      parties: await upload(files.parties), balances: await upload(files.balances), stock: await upload(files.stock) };
    const sent: unknown[] = [];
    await run((ctx) => compareDayNow({ ...ctx, jobs: { send: async (_j: unknown, input: unknown) => { sent.push(input); } } }, { date, files: ids }));
    return sent[0];
  };
  /** Runs the queued job, as the worker does. */
  const job = async (input: unknown) => {
    await defineJob(reconcileDayContract, reconcileDay, { before: readDayFiles, failed: markDayRefused }).handle({ input, by: `user:${me().userId}` },
      randomUUID(), { open: (principal, jobId, w, tx) => runInTransaction(db, tx ?? WRITE, principal, jobId, w, store),
        load: async () => me(), alert: async () => undefined, files: store });
  };
  const compare = async (date: string, files: DayFiles) => job(await queue(date, files));
  return { db, run, queue, job, compare };
}
