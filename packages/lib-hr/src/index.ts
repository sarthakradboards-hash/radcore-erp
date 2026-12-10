// The hr module's library (ADR-001 §5): its services, which apps/api's routes/hr.ts mounts.
export { addPerson, listPeople, updatePerson } from './services/employees.ts';
export { applicantList, employeeProfile, hire, moveStage, newApplicant, newOpening, openingList, openOrClose, signInFor, signInOf } from './services/hiring.ts';
export { hrSheets } from './sheets.ts';
