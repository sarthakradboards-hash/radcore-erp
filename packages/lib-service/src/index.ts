// lib-service's entry (ADR-001 §2): its services, for the api's route files.
export { checkBooks, closeYearChecked } from './services/books-check.ts';
export {
  addProductType, changeProductType, serviceSetup, servicePartsOf, setChecklist, setServiceModel, setServicePart,
} from './services/setup.ts';
export { settings } from './settings.ts';
