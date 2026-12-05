// Every job the worker runs (ADR-001 §8), checked by the permission manifest test (RAD-37): each module's job file,
// the one export job and the one import job (ADR-001 §8b), and the email jobs, which need start-up's mailer, and Meta's jobs, which need its client.
import { reportExports, vyaparParties } from '@radcore/lib-accounts';
import { metaCatchUpJob, metaCheckJob, metaFetchJob, NO_META, type MetaDeps } from '@radcore/lib-crm';
import { gstReportExports } from '@radcore/lib-gst';
import { defineExportJob, defineImportJob, type JobDefinition, type PushDeps } from '@radcore/lib-platform';
import { inviteEmailJob, passwordResetEmailJob, pushNotificationJob } from '@radcore/lib-platform/runtime';
import { vyaparItems } from '@radcore/lib-sales';
import { stockReportExports, vyaparOpeningBalances, vyaparOpeningStock } from '@radcore/lib-stock';
import accounts from './jobs/accounts.ts';
import crm from './jobs/crm.ts';
import ops from './jobs/ops.ts';
import platform from './jobs/platform.ts';
import sales from './jobs/sales.ts';
import { masters } from './masters.ts';

export const workerJobs = (start: Parameters<typeof passwordResetEmailJob>[0], push: PushDeps, meta: MetaDeps = NO_META): readonly JobDefinition[] =>
  [...platform, ...accounts, ...crm, ...ops, ...sales, defineExportJob([masters, ...reportExports, ...stockReportExports, ...gstReportExports]),
    defineImportJob([vyaparParties, vyaparItems, vyaparOpeningStock, vyaparOpeningBalances]), passwordResetEmailJob(start), inviteEmailJob(start),
    pushNotificationJob(push), metaFetchJob(meta), metaCatchUpJob(meta), metaCheckJob(meta)];
