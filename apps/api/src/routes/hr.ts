// lib-hr's routes (RAD-92).
import { defineRoute } from '@radcore/lib-platform';
import { newWeeklyOff, ownLeaveDays, timeOffOf, addPerson, exit, withdraw, ask, changeType, decide, leaveNow, newType, typeList, waiting, clockIt, clockNow, correct, dayList, holidayList, monthTotals, newHoliday, applicantList, employeeProfile, hire, listPeople, moveStage, newApplicant, newOpening, openingList, openOrClose, signInFor, suggestCode, updatePerson } from '@radcore/lib-hr';
import {
  setLeaveDays, setWeeklyOff, timeOff, addLeaveType, askLeave, decideLeave, listLeaveTypes, myLeave, updateLeaveType, waitingLeave, addHoliday, attendanceDays, attendanceMonth, clock, correctDay, listHolidays, myClock,
  addApplicant, addEmployee, addOpening, getEmployee, giveSignIn, recordExit, withdrawExit, hireApplicant, listApplicants, listEmployees, listOpenings, moveApplicant, setOpening, suggestEmployeeCode, updateEmployee,
} from '@radcore/lib-hr/contract';

export default [
  defineRoute(listEmployees, listPeople),
  defineRoute(addEmployee, addPerson),
  defineRoute(updateEmployee, updatePerson),
  defineRoute(suggestEmployeeCode, suggestCode),
  defineRoute(getEmployee, employeeProfile),
  defineRoute(giveSignIn, signInFor),
  defineRoute(recordExit, exit),
  defineRoute(withdrawExit, withdraw),
  defineRoute(listOpenings, openingList),
  defineRoute(addOpening, newOpening),
  defineRoute(setOpening, openOrClose),
  defineRoute(listApplicants, applicantList),
  defineRoute(addApplicant, newApplicant),
  defineRoute(moveApplicant, moveStage),
  defineRoute(hireApplicant, hire),
  defineRoute(myClock, clockNow),
  defineRoute(clock, clockIt),
  defineRoute(attendanceMonth, monthTotals),
  defineRoute(attendanceDays, dayList),
  defineRoute(correctDay, correct),
  defineRoute(listHolidays, holidayList),
  defineRoute(addHoliday, newHoliday),
  defineRoute(listLeaveTypes, typeList),
  defineRoute(timeOff, timeOffOf),
  defineRoute(setWeeklyOff, newWeeklyOff),
  defineRoute(setLeaveDays, ownLeaveDays),
  defineRoute(addLeaveType, newType),
  defineRoute(updateLeaveType, changeType),
  defineRoute(myLeave, leaveNow),
  defineRoute(askLeave, ask),
  defineRoute(waitingLeave, waiting),
  defineRoute(decideLeave, decide),
];
