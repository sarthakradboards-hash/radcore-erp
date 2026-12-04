// lib-service's routes: workshop setup (RAD-190).
import { defineRoute } from '@radcore/lib-platform';
import {
  addProductType, changeProductType, serviceSetup, servicePartsOf, setChecklist, setServiceModel, setServicePart,
} from '@radcore/lib-service';
import {
  createProductType, getServiceSetup, listServiceParts, putChecklist, putServiceModel, putServicePart, updateProductType,
} from '@radcore/lib-service/contract';

export default [
  defineRoute(getServiceSetup, serviceSetup),
  defineRoute(createProductType, addProductType),
  defineRoute(updateProductType, changeProductType),
  defineRoute(putChecklist, setChecklist),
  defineRoute(putServiceModel, setServiceModel),
  defineRoute(listServiceParts, servicePartsOf),
  defineRoute(putServicePart, setServicePart),
];
