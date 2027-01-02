// lib-service's entry (ADR-001 §2): its services, for the api's route files.
import type { Series } from '@radcore/lib-platform';
import { JOB_SERIES } from './services/numbering.ts';

export { checkBooks, closeYearChecked } from './services/books-check.ts';
export { stockHistory, unitList, unitTrail } from './services/stock-history.ts';
export { jobById, jobCustomer, jobDevice, jobModels, jobQueue, receiveForm, takeIn } from './services/jobs.ts';
export { clockOf, daysOpen, movesOf, turnaround } from './services/deadline.ts';
export { afterFormFilesMoved, counterFormFiles, moveFormFiles } from './services/counter-files.ts';
export { counterFormsSweep, counterForms, createCounterForm, discardForm, sweepCounterForms, type Captcha } from './services/counter.ts';
export { jobDashboard, jobRevenue } from './services/dashboard.ts';
export { jobRegister } from './services/register.ts';
export { serviceExports } from './services/report-exports.ts';
export { jobPhotoLink, jobSignatureLink } from './services/job-files.ts';
export { jobReceiptPrint } from './print/receipt.ts';
export { dropTechnician, jobAlarm, jobSeen, reassign, releaseLeaverJobs, releaseLeaverJobsJob, setTechnician, technicianSetup } from './services/technicians.ts';
export {
  answerEstimateNow, jobEstimate, notWorthRepairing, reviseEstimateNow, sendEstimateNow, setEstimate,
} from './services/estimates.ts';
export { blockedOnParts, cancelPartOrder, fitPart, jobSupply, orderPart, receivePart, resumeRepair } from './services/parts.ts';
export { approveByLink, confirmPhotosByLink, declineByLink, jobByLink, receiptsByLink, shareJobLink, startPhotoByLink, startSignatureByLink } from './services/track.ts';
export { TRACK_LINK_DAYS } from './settings.ts';
export { backToEstimate, backToRepair, billAgainNow, cancel, completeBillOn, dropBillOn, handBack, holdBillOn, jobWork, repairDone, reopen, returnUnrepaired } from './services/handback.ts';
export { cantFix, diagnose, jobPartsPicker, setJobChecks, setJobParts, setJobType } from './services/work.ts';
export {
  addProductType, changeProductType, serviceSetup, servicePartsOf, setChecklist, setServiceModel, setServicePart,
} from './services/setup.ts';
export { bookCredit, cancelClaim, claimableParts, claimsList, createClaim } from './services/claims.ts';
export { commissionBill, commissionBills } from './services/commission-bill.ts';
export { homeNumbers, searchAll } from './services/find.ts';
export { registerUnitRider, serviceUnit } from './services/units.ts';
export { settings } from './settings.ts';

/** This library's number series, for apps/api's catalogue (RAD-132, ADR-001 §8c). */
export const series: readonly Series[] = [JOB_SERIES];
