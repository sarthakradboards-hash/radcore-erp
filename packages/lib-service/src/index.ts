// lib-service's entry (ADR-001 §2): its services, for the api's route files.
import type { Series } from '@radcore/lib-platform';
import { JOB_SERIES } from './services/numbering.ts';

export { checkBooks, closeYearChecked } from './services/books-check.ts';
export { jobById, jobCustomer, jobDevice, jobModels, jobQueue, takeIn } from './services/jobs.ts';
export { jobReceiptPrint } from './print/receipt.ts';
export { cantFix, diagnose, jobPartsPicker, jobWork, setJobChecks, setJobParts } from './services/work.ts';

/** This library's number series, for apps/api's catalogue (RAD-132, ADR-001 §8c). */
export const series: readonly Series[] = [JOB_SERIES];
export {
  addProductType, changeProductType, serviceSetup, servicePartsOf, setChecklist, setServiceModel, setServicePart,
} from './services/setup.ts';
export { settings } from './settings.ts';
