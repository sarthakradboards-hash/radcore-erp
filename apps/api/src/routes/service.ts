// lib-service's routes: workshop setup (RAD-190), the desk's intake and job queue (RAD-180), and technicians (RAD-182). The fixed /jobs paths
// come before GET /jobs/:id, which would otherwise answer for them (Express takes the first match).
import { defineRoute } from '@radcore/lib-platform';
import {
  answerEstimateNow, counterForms, approveByLink, declineByLink, discardForm, jobByLink, receiveForm, shareJobLink, jobEstimate, notWorthRepairing, reviseEstimateNow, sendEstimateNow, setEstimate,
  addProductType, backToRepair, cancel, repairDone, reopen, returnUnrepaired, cantFix, changeProductType, diagnose, jobPartsPicker, jobWork, setJobChecks, setJobParts, setJobType, dropTechnician, jobAlarm, jobById, jobSeen, reassign, setTechnician, technicianSetup, jobCustomer, jobDevice, jobModels, jobPhotoLink, jobQueue, jobSignatureLink, serviceSetup, servicePartsOf, setChecklist,
  setServiceModel, setServicePart, takeIn,
} from '@radcore/lib-service';
import { jobPhotoFiles, jobSignatureFiles } from '@radcore/lib-platform/contract';
import {
  answerEstimate, approveJobLink, declineJobLink, discardCounterForm, listCounterForms, receiveCounterForm, shareJob, viewJobLink, getEstimate, markNotWorthRepairing, putEstimate, reviseEstimate, sendEstimate,
  ackJobAlarm, cancelJob, createProductType, handBackUnrepaired, markRepairDone, reopenJob, sendBackToRepair, getJobWork, listJobParts, markCantFix, putJobChecks, putJobParts, putJobType, submitDiagnosis, getJobAlarm, getTechnicians, putTechnician, reassignJob, removeTechnician, findJobCustomer, findJobDevice, getJob, getJobQueue, getServiceSetup, listJobModels, listServiceParts, putChecklist,
  putServiceModel, putServicePart, takeInJob, updateProductType,
} from '@radcore/lib-service/contract';

export default [
  defineRoute(shareJob, shareJobLink),
  defineRoute(viewJobLink, jobByLink),
  defineRoute(declineJobLink, declineByLink),
  defineRoute(approveJobLink, approveByLink),
  defineRoute(getServiceSetup, serviceSetup),
  defineRoute(createProductType, addProductType),
  defineRoute(updateProductType, changeProductType),
  defineRoute(putChecklist, setChecklist),
  defineRoute(putServiceModel, setServiceModel),
  defineRoute(listServiceParts, servicePartsOf),
  defineRoute(putServicePart, setServicePart),
  defineRoute(findJobCustomer, jobCustomer),
  defineRoute(listJobModels, jobModels),
  defineRoute(findJobDevice, jobDevice),
  defineRoute(getTechnicians, technicianSetup),
  defineRoute(putTechnician, setTechnician),
  defineRoute(removeTechnician, dropTechnician),
  defineRoute(listCounterForms, counterForms),
  defineRoute(getJobQueue, jobQueue),
  defineRoute(getJobAlarm, jobAlarm),
  defineRoute(takeInJob, takeIn),
  defineRoute(getJob, jobById),
  defineRoute(reassignJob, reassign),
  defineRoute(receiveCounterForm, receiveForm),
  defineRoute(discardCounterForm, discardForm),
  defineRoute(ackJobAlarm, jobSeen),
  // A job's files download only for someone who may see the job (own scope: its technician).
  defineRoute(jobPhotoFiles.downloadLink, jobPhotoLink),
  defineRoute(jobSignatureFiles.downloadLink, jobSignatureLink),
  defineRoute(getJobWork, jobWork),
  defineRoute(putJobChecks, setJobChecks),
  defineRoute(putJobType, setJobType),
  defineRoute(listJobParts, jobPartsPicker),
  defineRoute(putJobParts, setJobParts),
  defineRoute(submitDiagnosis, diagnose),
  defineRoute(markCantFix, cantFix),
  defineRoute(markRepairDone, repairDone),
  defineRoute(sendBackToRepair, backToRepair),
  defineRoute(handBackUnrepaired, returnUnrepaired),
  defineRoute(cancelJob, cancel),
  defineRoute(reopenJob, reopen),
  defineRoute(getEstimate, jobEstimate),
  defineRoute(putEstimate, setEstimate),
  defineRoute(sendEstimate, sendEstimateNow),
  defineRoute(reviseEstimate, reviseEstimateNow),
  defineRoute(answerEstimate, answerEstimateNow),
  defineRoute(markNotWorthRepairing, notWorthRepairing),
];
