// Every job the worker runs (ADR-001 §8), checked by the permission manifest test (RAD-37): each module's job file,
// the one export job and the one import job (ADR-001 §8b), and the email jobs, which need start-up's mailer, and Meta's jobs, which need its client.
import { reportExports, vyaparOpenDocuments, vyaparParties, vyaparTds } from '@radcore/lib-accounts';
import {
  metaCatchUpJob, metaCheckJob, metaFetchJob, NO_META, whatsappSendJob, whatsappTemplatesSyncJob, type MetaDeps, type WhatsappDeps,
} from '@radcore/lib-crm';
import { payslipEmailJob } from '@radcore/lib-payroll';
import { gstReportExports } from '@radcore/lib-gst';
import { purchasingReportExports } from '@radcore/lib-purchasing';
import { defineExportJob, defineImportJob, type JobDefinition, type PushDeps } from '@radcore/lib-platform';
import { inviteEmailJob, passwordResetEmailJob, pushNotificationJob } from '@radcore/lib-platform/runtime';
import { invoiceEmailJob, quoteEmailJob, salesExports, vyaparItems } from '@radcore/lib-sales';
import { serviceExports } from '@radcore/lib-service';
import { shopifyPushJob, stockReportExports, vyaparOpeningBalances, vyaparOpeningStock, type ShopifyPushDeps } from '@radcore/lib-stock';
import accounts from './jobs/accounts.ts';
import crm from './jobs/crm.ts';
import hr from './jobs/hr.ts';
import ops from './jobs/ops.ts';
import platform from './jobs/platform.ts';
import sales from './jobs/sales.ts';
import service from './jobs/service.ts';
import { masters } from './masters.ts';

export const workerJobs = (start: Parameters<typeof passwordResetEmailJob>[0], push: PushDeps, whatsapp: WhatsappDeps,
  store: Pick<ShopifyPushDeps, 'origin' | 'outbound'> = NO_STORE, meta: MetaDeps = NO_META): readonly JobDefinition[] =>
  [...platform, ...accounts, ...crm, ...hr, ...ops, ...sales, ...service, defineExportJob([masters, ...reportExports, ...stockReportExports, ...gstReportExports, ...serviceExports, ...salesExports, ...purchasingReportExports]),
    defineImportJob([vyaparParties, vyaparItems, vyaparOpeningStock, vyaparOpeningBalances, vyaparOpenDocuments, vyaparTds]), passwordResetEmailJob(start), inviteEmailJob(start), quoteEmailJob(start), invoiceEmailJob(start), payslipEmailJob(start),
    pushNotificationJob(push), whatsappSendJob(whatsapp), whatsappTemplatesSyncJob(whatsapp), shopifyPushJob({ secrets: push.secrets, ...store }),
    metaFetchJob(meta), metaCatchUpJob(meta), metaCheckJob(meta)];

/** The store's calls, which start-up fills in: without them (a test) the push finds no store and does nothing. */
const NO_STORE: Pick<ShopifyPushDeps, 'origin' | 'outbound'> = { origin: () => null, outbound: () => { throw new Error('no outbound client'); } };
