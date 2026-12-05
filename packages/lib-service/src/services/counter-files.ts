// A counter form's uploads (ADR-011 §7): checked to `incoming/form/<key>` and kept there until the device is received, so a
// discarded or expired form's files can be deleted under incoming/, the only place the app may delete (ADR-004 §2).
import { jobPhotos, jobSignatures, serviceTx } from '@radcore/db/service';
import { storeKeys, type BeforeJob, type Ctx, type JobContract } from '@radcore/lib-platform';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';

type Move = { keys: string[]; release: boolean };

/** What "Receive device" and a form's deletion leave to the worker: each key's staged copy moved to its record key, or removed. */
export const counterFormFiles: JobContract<Move> = {
  name: 'service.counter-form-files',
  principal: { kind: 'system', name: 'counter-form-files', permissions: [] },
  input: z.strictObject({ keys: z.array(z.string().min(1)).max(8), release: z.boolean() }),
};
export const moveFormFiles: BeforeJob<Move, undefined> = async ({ keys, release }, { files }) => {
  for (const key of keys) await (release ? files.releaseStaged(key) : files.deleteStaged(key));
};

/** The job's own work is its `before` step, outside the transaction. */
export const afterFormFilesMoved = (): Promise<void> => Promise.resolve();

/** The stored keys of a form's uploads: its photos and signatures. */
export async function formKeys(ctx: Ctx, id: string): Promise<string[]> {
  const tx = serviceTx(ctx);
  const [photos, signatures] = await Promise.all([tx.select({ id: jobPhotos.fileId }).from(jobPhotos).where(inArray(jobPhotos.jobId, [id])),
    tx.select({ id: jobSignatures.fileId }).from(jobSignatures).where(inArray(jobSignatures.jobId, [id]))]);
  return storeKeys(ctx, [...photos, ...signatures].map((r) => r.id));
}

/** After the commit: a received form's staged copies become the record (`release`), or a deleted form's are removed. */
export async function moveFormKeys(ctx: Ctx, keys: string[], release: boolean): Promise<void> {
  if (keys.length > 0) await ctx.jobs.send(counterFormFiles, { keys, release });
}
