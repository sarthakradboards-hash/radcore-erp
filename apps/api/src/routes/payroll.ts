// lib-payroll's routes (RAD-213): salary history and bank details, each with its approval routes (RAD-38).
import { defineApproval, defineRoute } from '@radcore/lib-platform';
import { accountNumberOf, bankSpec, newBank, newSalary, payOf, salarySpec } from '@radcore/lib-payroll';
import { bankApproval, getPay, proposeBank, proposeSalary, salaryApproval, showAccount } from '@radcore/lib-payroll/contract';

export default [
  defineRoute(getPay, payOf),
  defineRoute(showAccount, accountNumberOf),
  defineRoute(proposeSalary, newSalary),
  defineRoute(proposeBank, newBank),
  ...defineApproval(salaryApproval, salarySpec),
  ...defineApproval(bankApproval, bankSpec),
];
