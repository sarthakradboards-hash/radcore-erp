// lib-crm's jobs (ADR-001 §8): due follow-ups (RAD-109) and each outside door's enquiry (RAD-107). Meta's fetch, catch-up and
// check make outside calls, so start-up builds them (worker-jobs.ts).
import {
  followUpsDueWatch, formEnquiry, formEnquiryJob, googleLead, googleLeadJob, metaLead, metaLeadJob, tellFollowUpsDue, whatsappMessage,
  whatsappMessageJob,
} from '@radcore/lib-crm';
import { defineJob, defineWebhookJob } from '@radcore/lib-platform';

export default [defineJob(followUpsDueWatch, tellFollowUpsDue), defineWebhookJob(formEnquiryJob, formEnquiry),
  defineWebhookJob(googleLeadJob, googleLead), defineWebhookJob(metaLeadJob, metaLead),
  defineWebhookJob(whatsappMessageJob, whatsappMessage)];
