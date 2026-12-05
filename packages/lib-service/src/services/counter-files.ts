// A counter form's uploads (ADR-011 §7): checked to `incoming/form/<key>` and kept there until the device is received, so a
// discarded or expired form's files can be deleted under incoming/, the only place the app may delete (ADR-004 §2).
// Receive copies each to `<kind>/<file row id>`, its record key.
import { jobPhotos, jobSignatures, serviceTx } from '@radcore/db/service';
import { dropFiles, rekeyFiles, storeKeys, type BeforeJob, type Ctx, type JobContract } from '@radcore/lib-platform';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

type Move = { moves: { from: string; to: string | null }[] };

/** What "Receive device" and a form's deletion leave to the worker: each staged copy moved to its record key, or (`to` null) removed. */
export const counterFormFiles: JobContract<Move> = {
  name: 'service.counter-form-files',
  principal: { kind: 'system', name: 'counter-form-files', permissions: [] },
  input: z.strictObject({ moves: z.array(z.strictObject({ from: z.string().min(1), to: z.string().min(1).nullable() })).max(8) }),
};
export const moveFormFiles: BeforeJob<Move, undefined> = async ({ moves }, { files }) => {
  for (const { from, to } of moves) await (to === null ? files.deleteStaged(from) : files.releaseStaged(from, to));
};

/** The job's own work is its `before` step, outside the transaction. */
export const afterFormFilesMoved = (): Promise<void> => Promise.resolve();

/** The file ids of a form's uploads: its photos and signatures. */
async function formFileIds(ctx: Ctx, id: string): Promise<string[]> {
  const tx = serviceTx(ctx);
  const [photos, signatures] = await Promise.all([tx.select({ id: jobPhotos.fileId }).from(jobPhotos).where(eq(jobPhotos.jobId, id)),
    tx.select({ id: jobSignatures.fileId }).from(jobSignatures).where(eq(jobSignatures.jobId, id))]);
  return [...photos, ...signatures].map((r) => r.id);
}

/** A form's files as removals, read before the form's rows go; `sendFormMoves` queues them once the form is deleted. */
export async function formRemovals(ctx: Ctx, id: string): Promise<{ moves: Move['moves']; fileIds: string[] }> {
  const fileIds = await formFileIds(ctx, id);
  return { moves: (await storeKeys(ctx, fileIds)).map((from) => ({ from, to: null })), fileIds };
}

/** After the form's rows are gone: its files' rows go too (they point at nothing), and the worker removes the objects. */
export async function removeFormFiles(ctx: Ctx, removals: Awaited<ReturnType<typeof formRemovals>>): Promise<void> {
  await dropFiles(ctx, removals.fileIds);
  await sendFormMoves(ctx, removals.moves);
}

/** After the commit, the worker removes or copies each file. */
export async function sendFormMoves(ctx: Ctx, moves: Move['moves']): Promise<void> {
  if (moves.length > 0) await ctx.jobs.send(counterFormFiles, { moves });
}

/** At "Receive device": each file's key becomes `<kind>/<file row id>`, and after the commit its staged copy is copied there. */
export async function releaseFormFiles(ctx: Ctx, id: string): Promise<void> {
  await sendFormMoves(ctx, await rekeyFiles(ctx, await formFileIds(ctx, id)));
}
