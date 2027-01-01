// The hr module's library (ADR-001 §5): its services, which apps/api's routes/hr.ts mounts.
export { applyDueExits, exit, exitOf, exitsJob, leaverUsers, withdraw } from './services/exits.ts';
export { addPerson, listPeople, suggestCode, updatePerson } from './services/employees.ts';
export { applicantList, employeeProfile, hire, moveStage, namesOf, newApplicant, newOpening, openingList, openOrClose, signInFor, signInOf } from './services/hiring.ts';
export { hrSheets } from './sheets.ts';
export { clockIt, clockNow, mine, correct, dayList, holidayList, monthTotals, newHoliday } from './services/attendance.ts';
export { settings, LATES_PER_HALF_DAY, RULES_CONFIRMED, WEEKLY_OFF, WEEKLY_OFF_NEEDS_PRESENCE } from './settings.ts';
export { setMonthClosed } from './services/month-locks.ts';
export { paidDaysOf, type DayRules } from './services/months.ts';
export { encashableHalves, accrueLeave, accrueMonth, ask, changeType, decide, leaveAccrualJob, leaveNow, newType, typeList, waiting } from './services/leave.ts';
export { newWeeklyOff, ownLeaveDays, timeOffOf } from './services/time-off.ts';
export { confirmPayslipAddress, payslipAddresses, payslipAddressView, type PayslipAddress } from './services/payslip-address.ts';
