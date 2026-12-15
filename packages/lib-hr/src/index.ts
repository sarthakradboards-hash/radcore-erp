// The hr module's library (ADR-001 §5): its services, which apps/api's routes/hr.ts mounts.
export { addPerson, listPeople, updatePerson } from './services/employees.ts';
export { applicantList, employeeProfile, hire, moveStage, newApplicant, newOpening, openingList, openOrClose, signInFor, signInOf } from './services/hiring.ts';
export { hrSheets } from './sheets.ts';
export { clockIt, clockNow, correct, dayList, holidayList, monthTotals, newHoliday } from './services/attendance.ts';
export { settings } from './settings.ts';
export { accrueLeave, accrueMonth, ask, changeType, decide, leaveAccrualJob, leaveNow, newType, typeList, waiting } from './services/leave.ts';
