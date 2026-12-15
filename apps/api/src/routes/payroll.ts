// lib-payroll's routes (RAD-213): salary history and bank details, each with its approval routes (RAD-38).
import { defineApproval, defineRoute } from '@radcore/lib-platform';
import { accountNumberOf, advance, bankSpec, monthOf, months, monthSpec, newBank, newSalary, pay, payOf, prepare, reopen, salarySpec } from '@radcore/lib-payroll';
import { bankApproval, getPay, getPayrollMonth, giveAdvance, listPayrollMonths, monthApproval, payMonth, prepareMonth, proposeBank, proposeSalary, reopenMonth, salaryApproval, showAccount } from '@radcore/lib-payroll/contract';

export default [
  defineRoute(getPay, payOf),
  defineRoute(showAccount, accountNumberOf),
  defineRoute(proposeSalary, newSalary),
  defineRoute(proposeBank, newBank),
  defineRoute(listPayrollMonths, months),
  defineRoute(getPayrollMonth, monthOf),
  defineRoute(prepareMonth, prepare),
  defineRoute(reopenMonth, reopen),
  defineRoute(payMonth, pay),
  defineRoute(giveAdvance, advance),
  ...defineApproval(monthApproval, monthSpec),
  ...defineApproval(salaryApproval, salarySpec),
  ...defineApproval(bankApproval, bankSpec),
];
