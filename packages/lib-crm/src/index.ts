// The crm module's library (ADR-001 §5): its services, which apps/api's routes/crm.ts mounts.
export {
  createEnquiryForm, formEnquiry, formEnquiryJob, googleLead, googleLeadJob, metaLead, metaLeadJob, takeFormEnquiry, turnstileBefore, whatsappMessage, type Turnstile,
  whatsappMessageJob,
} from './services/doors.ts';
export { catchUpMeta, checkMeta, metaCatchUpJob, metaCheckJob, metaFetchJob, NO_META, type MetaDeps } from './services/meta-leads.ts';
export { settings, whatsappSendJob, whatsappTemplatesSyncJob, type WhatsappDeps } from './services/whatsapp-send.ts';
export {
  addLostReason, addPlan, addQuickReply, changeLostReason, changePlan, changeQuickReply, leadLists,
} from './services/lead-lists.ts';
export {
  assignLeadOwner, followUpDone, followUpDue, followUpsDueWatch, leadCounts, leadHolders, handOver, heldLeads, listLeadsPage, moveLeadStage, putOnPlan, quickReplyText,
  holdLeadToQuote, linkLeadParty, tellFollowUpsDue, updateLeadDetails, findLeads,
} from './services/pipeline.ts';
export { captureEnquiry, leadById, repeatEnquiry, type Capture } from './services/leads.ts';
export { addLeadSource, changeLeadSource, leadSourcesList, setAsidePage } from './services/sources.ts';
export { addAdSpend, addCampaign, adSpendPage, campaignPath, campaignsPage, costPerLeadIn, endCampaignNow } from './services/campaigns.ts';
export { backToInterested, endFollowUps, leadConverted, leadNames, leadOpens } from './services/lead-bookings.ts';
export { holdLead } from './services/lead-locks.ts';
