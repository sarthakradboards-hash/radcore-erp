// lib-crm's jobs (ADR-001 §8): due follow-ups (RAD-109) and each outside door's enquiry (RAD-107); Meta's waits for M7.
import {
  followUpsDueWatch, formEnquiry, formEnquiryJob, googleLead, googleLeadJob, metaLeadJob, metaLeadWaiting, tellFollowUpsDue, whatsappMessage,
  whatsappMessageJob,
} from '@radcore/lib-crm';
import { defineJob, defineWebhookJob } from '@radcore/lib-platform';

export default [defineJob(followUpsDueWatch, tellFollowUpsDue), defineWebhookJob(formEnquiryJob, formEnquiry),
  defineWebhookJob(googleLeadJob, googleLead), defineWebhookJob(metaLeadJob, metaLeadWaiting),
  defineWebhookJob(whatsappMessageJob, whatsappMessage)];
