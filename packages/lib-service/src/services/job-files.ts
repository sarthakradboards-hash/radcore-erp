// A job's photos and signatures download only for someone who may see the job (RAD-182, auditor-2's NIT on RAD-180): at
// own scope that is its technician, so a file id alone opens nothing. The link itself is the platform's, event and all.
import { jobPhotos, jobs, jobSignatures, serviceTx } from '@radcore/db/service';
import { found, jobPhotoFileService, jobSignatureFileService, listScope, type Ctx } from '@radcore/lib-platform';
import { and, eq } from 'drizzle-orm';

export const jobPhotoLink = async (ctx: Ctx, input: { id: string }) => {
  await found(serviceTx(ctx).select({ id: jobPhotos.fileId }).from(jobPhotos).innerJoin(jobs, eq(jobs.id, jobPhotos.jobId))
    .where(and(eq(jobPhotos.fileId, input.id), listScope(ctx, 'jobs:read', jobs.technicianId))), 'Not found');
  return jobPhotoFileService.downloadLink(ctx, input);
};

export const jobSignatureLink = async (ctx: Ctx, input: { id: string }) => {
  await found(serviceTx(ctx).select({ id: jobSignatures.fileId }).from(jobSignatures).innerJoin(jobs, eq(jobs.id, jobSignatures.jobId))
    .where(and(eq(jobSignatures.fileId, input.id), listScope(ctx, 'jobs:read', jobs.technicianId))), 'Not found');
  return jobSignatureFileService.downloadLink(ctx, input);
};
