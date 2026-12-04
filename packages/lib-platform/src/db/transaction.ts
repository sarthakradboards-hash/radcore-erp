// The one transaction opener the apps use (ADR-002 §4): the generic route handler and the job runner call it, and
// nothing else can, because only the runtime entry exports it (L7).
import { jobsOutbox, platformTx, settings as settingsTable } from '@radcore/db/platform';
import { openTransaction, type Database, type TxSpec } from '@radcore/db/schema';
import { sightOf } from '@radcore/lib-common';
import { z } from 'zod';
import { principalId, type Ctx, type Files, type Jobs, type Owned, type Principal } from '../ctx.ts';
import { AppError } from '../errors.ts';
import { mayUse } from '../scope.ts';
import { Settings, type StoredSetting } from '../settings.ts';

/** The row the test copy's seed writes last (tools/sample-data.ts): this database holds sample data only (ADR-004 §7). */
export const SAMPLE_DATA_MARKER: StoredSetting<unknown> = { key: 'platform.sample_data', schema: z.unknown(), fallback: null };
// The test copy runs no worker (ADR-004 §7), so a queued job would never run: refused at the send, with the reason.
const NO_WORKER = 'This runs in the background, and the test copy has no background worker: imports, exports, file uploads, bank '
  + 'statements and emails work on the full system only';

/**
 * Runs `fn` with a Ctx in one transaction of the contract's kind, as `principal`. The settings are read once, first,
 * in the same transaction, so the whole request sees one version of them (RAD-48).
 */
// A process built without a file store (a test, the relay) gets a ctx.files that says so, rather than no member.
const noStore = (): Promise<never> => Promise.reject(new Error('this process has no file store (RAD-43)'));
const NO_FILES: Files = Object.freeze({ presignUpload: noStore, downloadUrl: noStore, viewUrl: noStore });

export function runInTransaction<R>(db: Database, spec: TxSpec, principal: Principal, requestId: string,
  fn: (ctx: Ctx) => Promise<R>, store?: Files): Promise<R> {
  // Each process builds its store once from config.s3 (the api and worker mains) and passes it here (ADR-001 §8).
  const files: Files = store === undefined ? NO_FILES
    : Object.freeze({ presignUpload: store.presignUpload, downloadUrl: store.downloadUrl, viewUrl: store.viewUrl });
  return openTransaction(db, spec, { principal: principalId(principal), requestId }, async (tx) => {
    const rows = await platformTx({ tx }).select({ key: settingsTable.key, value: settingsTable.value }).from(settingsTable);
    // The outbox row is written with the request's own transaction: it commits or rolls back with the save.
    const jobs: Jobs = Object.freeze({
      send: async (job, input) => {
        if (rows.some((r) => r.key === SAMPLE_DATA_MARKER.key)) throw new AppError('needs_worker', NO_WORKER);
        await platformTx({ tx }).insert(jobsOutbox).values({ name: job.name, data: job.input.parse(input),
          principal: principalId(principal), requestId });
      },
    });
    const can = (permission: string, record?: Owned) => mayUse(principal, permission, record);
    const see = (permission: string, record: Owned) => {
      if (!can(permission, record)) throw new AppError('not_found', 'Not found');
    };
    // A job or a test has no browser behind it: the principal's keys decide. The handler sets a request's own.
    const shows = sightOf(principal.permissions);
    return fn(Object.freeze({ tx, principal, requestId, settings: new Settings(rows), jobs, files, can, see, shows }));
  });
}
