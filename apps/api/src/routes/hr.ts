// lib-hr's routes (RAD-92).
import { defineRoute } from '@radcore/lib-platform';
import { addPerson, applicantList, employeeProfile, hire, listPeople, moveStage, newApplicant, newOpening, openingList, openOrClose, signInFor, updatePerson } from '@radcore/lib-hr';
import {
  addApplicant, addEmployee, addOpening, getEmployee, giveSignIn, hireApplicant, listApplicants, listEmployees, listOpenings, moveApplicant, setOpening, updateEmployee,
} from '@radcore/lib-hr/contract';

export default [
  defineRoute(listEmployees, listPeople),
  defineRoute(addEmployee, addPerson),
  defineRoute(updateEmployee, updatePerson),
  defineRoute(getEmployee, employeeProfile),
  defineRoute(giveSignIn, signInFor),
  defineRoute(listOpenings, openingList),
  defineRoute(addOpening, newOpening),
  defineRoute(setOpening, openOrClose),
  defineRoute(listApplicants, applicantList),
  defineRoute(addApplicant, newApplicant),
  defineRoute(moveApplicant, moveStage),
  defineRoute(hireApplicant, hire),
];
