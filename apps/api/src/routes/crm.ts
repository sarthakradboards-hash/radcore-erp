// lib-crm's routes (RAD-106, RAD-109, RAD-110).
import { defineRoute } from '@radcore/lib-platform';
import {
  addLostReason, addPlan, addQuickReply, assignLeadOwner, captureEnquiry, leadHolders, handOver, heldLeads, changeLostReason, changePlan, changeQuickReply, followUpDone,
  leadById, leadLists, listLeadsPage, leadCounts, moveLeadStage, putOnPlan, quickReplyText, updateLeadDetails,
  addAdSpend, addCampaign, addLeadSource, adSpendPage, campaignsPage, changeLeadSource, costPerLeadIn, endCampaignNow, leadSourcesList,
  setAsidePage, catchUpMeta, checkMeta,
} from '@radcore/lib-crm';
import {
  assignLead, captureLead, createLostReason, createPlan, createQuickReply, followUpLead, getLead, getLeadCounts, getLeadLists, listLeadHolders, listLeads, getHeldLeads, handOverLeads, moveLead,
  planLead, quickReply, updateLead, updateLostReason, updatePlan, updateQuickReply,
  costPerLead, createCampaign, createLeadSource, endCampaign, listAdSpend, listCampaigns, listLeadSources, listSetAside, recordAdSpend,
  updateLeadSource, catchUpMetaLeads, checkMetaConnection,
} from '@radcore/lib-crm/contract';

export default [
  defineRoute(captureLead, captureEnquiry),
  // Before GET /leads/:id, which would otherwise answer for it (Express takes the first match).
  defineRoute(listLeadHolders, leadHolders),
  defineRoute(getHeldLeads, heldLeads),
  defineRoute(handOverLeads, handOver),
  defineRoute(getLeadCounts, leadCounts),
  defineRoute(getLead, leadById),
  defineRoute(listLeads, listLeadsPage),
  defineRoute(getLeadLists, leadLists),
  defineRoute(createLostReason, addLostReason),
  defineRoute(updateLostReason, changeLostReason),
  defineRoute(createPlan, addPlan),
  defineRoute(updatePlan, changePlan),
  defineRoute(createQuickReply, addQuickReply),
  defineRoute(updateQuickReply, changeQuickReply),
  defineRoute(updateLead, updateLeadDetails),
  defineRoute(moveLead, moveLeadStage),
  defineRoute(followUpLead, followUpDone),
  defineRoute(planLead, putOnPlan),
  defineRoute(quickReply, quickReplyText),
  defineRoute(assignLead, assignLeadOwner),
  defineRoute(listLeadSources, leadSourcesList),
  defineRoute(createLeadSource, addLeadSource),
  defineRoute(updateLeadSource, changeLeadSource),
  defineRoute(listSetAside, setAsidePage),
  defineRoute(listCampaigns, campaignsPage),
  defineRoute(createCampaign, addCampaign),
  defineRoute(endCampaign, endCampaignNow),
  defineRoute(listAdSpend, adSpendPage),
  defineRoute(recordAdSpend, addAdSpend),
  defineRoute(costPerLead, costPerLeadIn),
  defineRoute(checkMetaConnection, checkMeta),
  defineRoute(catchUpMetaLeads, catchUpMeta),
];
