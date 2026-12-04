// lib-service's routes: workshop setup (RAD-190), and the desk's intake and job queue (RAD-180). The fixed /jobs paths
// come before GET /jobs/:id, which would otherwise answer for them (Express takes the first match).
import { defineRoute } from '@radcore/lib-platform';
import {
  addProductType, cantFix, changeProductType, diagnose, jobById, jobPartsPicker, jobWork, setJobChecks, setJobParts, jobCustomer, jobDevice, jobModels, jobQueue, serviceSetup, servicePartsOf, setChecklist,
  setServiceModel, setServicePart, takeIn,
} from '@radcore/lib-service';
import {
  createProductType, findJobCustomer, getJobWork, listJobParts, markCantFix, putJobChecks, putJobParts, submitDiagnosis, findJobDevice, getJob, getJobQueue, getServiceSetup, listJobModels, listServiceParts, putChecklist,
  putServiceModel, putServicePart, takeInJob, updateProductType,
} from '@radcore/lib-service/contract';

export default [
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
  defineRoute(getJobQueue, jobQueue),
  defineRoute(takeInJob, takeIn),
  defineRoute(getJob, jobById),
  defineRoute(getJobWork, jobWork),
  defineRoute(putJobChecks, setJobChecks),
  defineRoute(listJobParts, jobPartsPicker),
  defineRoute(putJobParts, setJobParts),
  defineRoute(submitDiagnosis, diagnose),
  defineRoute(markCantFix, cantFix),
];
