// The upload routes' services and the upload check (RAD-43, RC-096, RC-191). The browser sends the bytes straight to
// S3; checking them there is a network call, so a job does it before its transaction opens (ADR-001 §8).
import { files, platformTx } from '@radcore/db/platform';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Ctx } from '../ctx.ts';
import { AppError, found } from '../errors.ts';
import type { BeforeJob, JobContract, JobMeta } from '../jobs.ts';
import { recordSecurityEvent } from '../security-events.ts';
import { FILE_KINDS, isViewKind, showsPrices, type FileKind } from './kinds.ts';
import { UploadRefused } from './store.ts';

type CheckInput = { id: string; kind: FileKind; key: string; staged?: boolean | undefined };
const mustBeReady = (status: string, path?: readonly (string | number)[]) => {
  const refuse = (code: string, message: string) => new AppError(code, message, path === undefined ? [] : [{ path: [...path], code, message }]);
  if (status === 'refused') throw refuse('upload_refused', 'This file didn\'t pass its check (size, type or content). Upload it again');
  if (status !== 'ready') throw refuse('not_ready', 'This file is still being checked. Try again in a moment');
};
type Checked = { ok: true; size: number } | { ok: false };

/** Queued by confirmUpload. The id, kind and key come from the file's row, never from the browser. */
export const fileCheck: JobContract<CheckInput> = {
  name: 'platform.file-check',
  principal: { kind: 'system', name: 'file-check', permissions: [] },
  input: z.strictObject({ id: z.uuid(), kind: z.enum(Object.keys(FILE_KINDS) as [FileKind, ...FileKind[]]), key: z.string().min(1), staged: z.boolean().optional() }),
};

/** Before the job's transaction: the S3 check. A refusal is its answer; any other failure (S3 down) is retried. */
export const checkUpload: BeforeJob<CheckInput, Checked> = async ({ kind, key, staged }, { files: store }) => {
  try {
    return { ok: true, size: (await store.verifyUpload(key, kind, staged)).size };
  } catch (err) {
    if (err instanceof UploadRefused) return { ok: false };
    throw err;
  }
};

/** In the job's transaction: the check's answer, on a file still checking. A repeated job changes nothing. */
export async function recordFileCheck(ctx: Ctx, { id, key }: CheckInput, { before }: JobMeta & { before: Checked }): Promise<void> {
  await platformTx(ctx).update(files).set(before.ok ? { status: 'ready', size: before.size } : { status: 'refused' })
    .where(and(eq(files.id, id), eq(files.storeKey, key), eq(files.status, 'checking')));
}

/**
 * A kind's three services, for its contracts in ./contract (photoFiles and the rest). Another kind's id is not_found.
 * shortcut: access is per kind, not per record; once files attach to bills or HR records, reading one should follow
 * its parent record's access (auditor-2, RAD-43).
 */
const fileServices = (kind: FileKind) => Object.freeze({
  async startUpload(ctx: Ctx, { filename, contentType }: { filename: string; contentType: string }) {
    const { key, url, fields } = await ctx.files.presignUpload(kind, contentType);
    const [row] = await platformTx(ctx).insert(files).values({ kind, storeKey: key, filename, contentType })
      .returning({ id: files.id });
    if (row === undefined) throw new Error('the file row was not stored');
    return { id: row.id, url, fields };
  },

  async confirmUpload(ctx: Ctx, { id }: { id: string }) {
    const tx = platformTx(ctx);
    const [row] = await tx.update(files).set({ status: 'checking' })
      .where(and(eq(files.id, id), eq(files.kind, kind), eq(files.status, 'pending'))).returning({ key: files.storeKey });
    if (row === undefined) {
      const [known] = await tx.select({ id: files.id }).from(files).where(and(eq(files.id, id), eq(files.kind, kind)));
      throw known === undefined ? new AppError('not_found', 'Not found')
        : new AppError('not_pending', 'This file was confirmed already');
    }
    await ctx.jobs.send(fileCheck, { id, kind, key: row.key });
    return { status: 'checking' as const };
  },

  async downloadLink(ctx: Ctx, { id }: { id: string }) {
    if (showsPrices(kind) && !ctx.can('cost:read')) throw new AppError('forbidden', 'This file shows prices. Ask an admin if you need it.');
    const row = await found(platformTx(ctx).select({ key: files.storeKey, filename: files.filename, status: files.status })
      .from(files).where(and(eq(files.id, id), eq(files.kind, kind))), 'Not found');
    mustBeReady(row.status);
    // Every link handed out is a download (RC-031): the event commits with this answer, or neither does.
    await recordSecurityEvent(ctx, { kind: 'download', detail: { fileId: id } },
      { userId: ctx.principal.kind === 'user' ? ctx.principal.userId : null, device: null });
    return { url: await ctx.files.downloadUrl(row.key, row.filename) };
  },
});
export const photoFileService = fileServices('photo');
/** Item pictures upload and confirm like any kind; they're seen through viewLinks, never downloaded (RAD-89). */
export const itemPictureFileService = fileServices('item_picture');

/** Confirms those of these files that are still pending, as confirmUpload does one (a counter form's holder names no file,
 * RAD-181): each goes to its check, `staged` for a counter form's (its checked copy stays under incoming/form/, ADR-011 §7). Files already confirmed are left. */
export async function confirmPendingFiles(ctx: Ctx, ids: readonly string[], staged = false): Promise<void> {
  if (ids.length === 0) return;
  const rows = await platformTx(ctx).update(files).set({ status: 'checking' })
    .where(and(inArray(files.id, [...ids]), eq(files.status, 'pending'))).returning({ id: files.id, kind: files.kind, key: files.storeKey });
  for (const r of rows) await ctx.jobs.send(fileCheck, { id: r.id, kind: r.kind as FileKind, key: r.key, ...staged ? { staged } : {} });
}

/** The stored keys of these files, for a module that moves or removes them with their record (a counter form's, RAD-181). */
export async function storeKeys(ctx: Ctx, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  return (await platformTx(ctx).select({ key: files.storeKey }).from(files).where(inArray(files.id, [...ids]))).map((r) => r.key);
}

/** Of these files, those still `pending`: presigned, and never confirmed as uploaded. */
export async function pendingFiles(ctx: Ctx, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  return (await platformTx(ctx).select({ id: files.id }).from(files).where(and(inArray(files.id, [...ids]), eq(files.status, 'pending')))).map((r) => r.id);
}

/** Removes these files' rows once nothing refers to them (a deleted counter form's, RAD-181); their objects go by the job that removes the staged copies. */
export async function dropFiles(ctx: Ctx, ids: readonly string[]): Promise<void> {
  if (ids.length > 0) await platformTx(ctx).delete(files).where(inArray(files.id, [...ids]));
}

/** Gives each of these files its record key, `<kind>/<file row id>` (a counter form's, when its device is received,
 * ADR-011 §7); returns the move from the key it had, for the job that copies the object. */
export async function rekeyFiles(ctx: Ctx, ids: readonly string[]): Promise<{ from: string; to: string }[]> {
  const tx = platformTx(ctx);
  const moves: { from: string; to: string }[] = [];
  for (const id of ids) {
    const [row] = await tx.select({ kind: files.kind, key: files.storeKey }).from(files).where(eq(files.id, id));
    if (row === undefined || row.key === `${row.kind}/${id}`) continue;
    await tx.update(files).set({ storeKey: `${row.kind}/${id}` }).where(eq(files.id, id));
    moves.push({ from: row.key, to: `${row.kind}/${id}` });
  }
  return moves;
}

/** A ready file of `kind`, for a module attaching it to its own record (item pictures, RAD-89). Another kind's id is
 * not_found, or with `wrongKind`, `wrong_file_kind` naming `path` (a checklist's files, RAD-117, RC-208); a file still
 * checking is not_ready, and one the check refused is upload_refused, as a download says; `named` puts those two on
 * `wrongKind`'s path too, for a form with several files. */
export async function readyFile(ctx: Ctx, kind: FileKind, id: string, o: { wrongKind?: readonly (string | number)[]; named?: boolean } = {}):
  Promise<{ id: string; key: string; contentType: string; filename: string }> {
  const [row] = await platformTx(ctx).select({ status: files.status, kind: files.kind, key: files.storeKey, contentType: files.contentType, filename: files.filename })
    .from(files).where(eq(files.id, id));
  if (row !== undefined && row.kind !== kind && o.wrongKind !== undefined) {
    throw new AppError('wrong_file_kind', 'This file was uploaded as something else', [{ path: [...o.wrongKind], code: 'wrong_file_kind',
      message: `Upload it as a ${kind.replaceAll('_', ' ')}` }]);
  }
  if (row === undefined || row.kind !== kind) throw new AppError('not_found', 'Not found');
  mustBeReady(row.status, o.named === true ? o.wrongKind : undefined);
  // Its stored key and checked type too, for a worker job that reads it (a bank statement, RAD-159).
  return { id, key: row.key, contentType: row.contentType, filename: row.filename };
}

/** View links for a view kind's ready files (item pictures, RAD-89; ADR-004 §2): inline, with no download event, since
 * such a file isn't sensitive. Any other kind is a download (RC-031), so asking here is a code mistake. */
export async function viewLinks(ctx: Ctx, kind: FileKind, ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (!isViewKind(kind)) throw new TypeError(`${kind} files are downloaded, with an event, not viewed`);
  if (ids.length === 0) return new Map();
  const rows = await platformTx(ctx).select({ id: files.id, key: files.storeKey, contentType: files.contentType }).from(files)
    .where(and(inArray(files.id, [...ids]), eq(files.kind, kind), eq(files.status, 'ready')));
  return new Map(await Promise.all(rows.map(async (r) => [r.id, await ctx.files.viewUrl(r.key, r.contentType)] as const)));
}
export const resumeFileService = fileServices('resume');
export const statementFileService = fileServices('statement');
export const importFileService = fileServices('import');
export const deliveryPhotoFileService = fileServices('delivery_photo');
export const deliveryNoteFileService = fileServices('delivery_note');
export const purchaseBillFileService = fileServices('purchase_bill');
export const expenseBillFileService = fileServices('expense_bill');
export const jobPhotoFileService = fileServices('job_photo');
export const jobSignatureFileService = fileServices('job_signature');
export const supplierCreditFileService = fileServices('supplier_credit');
