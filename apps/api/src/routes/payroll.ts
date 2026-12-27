// lib-payroll's routes (RAD-213): salary history and bank details, each with its approval routes (RAD-38).
import { defineApproval, defineRoute } from '@radcore/lib-platform';
import { accountNumberOf, bankListOf, confirmPayslipEmail, payslipAddressOf, payslipEmailCountsOf, payslipEmailStatus, resendPayslipEmail, myPayslipList, payslipByLink, payslipLinks, revokePayslipLinkNow, sharePayslipLink, addEsic, addLwf, addPf, addPt, advance, confirmStatutory, statutory, bankSpec, monthOf, months, monthSpec, newBank, newSalary, pay, payOf, prepare, prepareLeaver, reopen, salarySpec } from '@radcore/lib-payroll';
import { addEsicRate, bankList, confirmPayslip, payslipAddress, payslipEmailCounts, payslipEmails, resendPayslip, listPayslipLinks, myPayslips, revokePayslipLink, sharePayslip, viewPayslipLink, addLwfRate, addPfRate, addPtSlab, bankApproval, confirmStatutory as confirmRow, listStatutory, getPay, getPayrollMonth, giveAdvance, listPayrollMonths, monthApproval, payMonth, prepareFinal, prepareMonth, proposeBank, proposeSalary, reopenMonth, salaryApproval, showAccount } from '@radcore/lib-payroll/contract';

export default [
  defineRoute(getPay, payOf),
  defineRoute(showAccount, accountNumberOf),
  defineRoute(proposeSalary, newSalary),
  defineRoute(proposeBank, newBank),
  defineRoute(listPayrollMonths, months),
  defineRoute(getPayrollMonth, monthOf),
  defineRoute(prepareMonth, prepare),
  defineRoute(prepareFinal, prepareLeaver),
  defineRoute(reopenMonth, reopen),
  defineRoute(payMonth, pay),
  defineRoute(giveAdvance, advance),
  defineRoute(myPayslips, myPayslipList),
  defineRoute(sharePayslip, sharePayslipLink),
  defineRoute(listPayslipLinks, payslipLinks),
  defineRoute(revokePayslipLink, revokePayslipLinkNow),
  defineRoute(viewPayslipLink, payslipByLink),
  defineRoute(bankList, bankListOf),
  defineRoute(payslipEmails, payslipEmailStatus),
  defineRoute(payslipEmailCounts, payslipEmailCountsOf),
  defineRoute(payslipAddress, payslipAddressOf),
  defineRoute(confirmPayslip, confirmPayslipEmail),
  defineRoute(resendPayslip, resendPayslipEmail),
  defineRoute(listStatutory, statutory),
  defineRoute(addPfRate, addPf),
  defineRoute(addEsicRate, addEsic),
  defineRoute(addPtSlab, addPt),
  defineRoute(addLwfRate, addLwf),
  defineRoute(confirmRow, confirmStatutory),
  ...defineApproval(monthApproval, monthSpec),
  ...defineApproval(salaryApproval, salarySpec),
  ...defineApproval(bankApproval, bankSpec),
];
