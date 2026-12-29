// What the Vyapar step tests (RAD-162, RAD-166) share: a made-up sheet uploaded, its run started as the API would and its
// job run as the worker would.
import { randomUUID } from 'node:crypto';
import { defineImport, defineImportJob, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { runInTransaction, type createDatabase } from '@radcore/lib-platform/runtime';

const WRITE = { readOnly: false, isolation: 'read committed' } as const;
type Step = Parameters<typeof defineImport>[0];

/** `q` writes as the test's system principal; the first of `steps` is the one `start`, `result` and `run` use by default. */
export function importRunner(db: () => ReturnType<typeof createDatabase>, q: (text: string, values: unknown[]) => Promise<unknown>,
  filename: string, steps: [Step, ...Step[]]) {
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db(), WRITE, p, randomUUID(), fn);
  const job = defineImportJob(steps);
  const stored = new Map<string, string>();
  const files: FileStore = {
    readFile: async (key) => new TextEncoder().encode(stored.get(key) ?? ''),
    putFile: async () => { throw new Error('not used here'); },
    downloadUrl: async () => '', viewUrl: async () => '', releaseStaged: async () => undefined, deleteStaged: async () => undefined, verifyUpload: async () => ({ size: 0, contentType: '' }),
    presignUpload: async () => ({ key: '', url: '', fields: {} }),
  };
  const upload = async (text: string) => {
    const fileId = randomUUID();
    const key = `import/${fileId}`;
    stored.set(key, text);
    await q(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status) select $1, 'import', $2, '${filename}',
      'text/csv', $3, 'ready' from p`, [fileId, key, text.length]);
    return fileId;
  };
  const queued = new Map<string, unknown>();
  const start = (p: Principal, fileId: string, commit: boolean, step = steps[0]) =>
    as(p, async (ctx) => (await defineImport(step)[0]?.service({ ...ctx, jobs: { send: async (_j: unknown, input: unknown) => {
      queued.set((input as { runId: string }).runId, input); } } }, { fileId, commit }, { before: undefined })) as { id: string });
  /** `written` holds the job's transaction open before it commits: how a close is run at the same time. */
  const handle = (p: Principal & { kind: 'user' }, runId: string, written?: () => Promise<void>) =>
    job.handle({ input: queued.get(runId), by: `user:${p.userId}` }, randomUUID(), {
      open: (principal, jobId, w, tx) => runInTransaction(db(), tx ?? WRITE, principal, jobId, async (ctx) => {
        const done = await w(ctx);
        await written?.();
        return done;
      }, files),
      load: async () => p, alert: async () => undefined, files,
    });
  const result = (p: Principal, runId: string, step = steps[0]) => as(p, async (ctx) => defineImport(step)[1]?.service(ctx, { id: runId }, { before: undefined }) as Promise<{
    status: string; rows: number | null; problems: { row: number; column: string; message: string }[] }>);
  const run = async (p: Principal & { kind: 'user' }, fileId: string, commit: boolean, written?: () => Promise<void>, step = steps[0]) => {
    const { id: runId } = await start(p, fileId, commit, step);
    await handle(p, runId, written);
    return result(p, runId, step);
  };
  return { job, files, upload, queued, start, handle, result, run };
}
