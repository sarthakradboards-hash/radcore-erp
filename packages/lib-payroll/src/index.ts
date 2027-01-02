// lib-payroll (ADR-014): salary, bank details and, later, the payroll month.
export { accountNumberOf, bankSpec, newBank, newSalary, payOf, salarySpec } from './services/pay.ts';
export { advance } from './services/advances.ts';
export { checks, monthOf, monthSpec, prepare, prepareLeaver, reopen } from './services/runs.ts';
export { months, pay, payAsOwner } from './services/month-pay.ts';
export { bankListOf, myPayslipList, payslipByLink, payslipPrint, payslipLinks, revokePayslipLinkNow, sharePayslipLink } from './services/payslips.ts';
export { addEsic, addLwf, addPf, addPt, confirm as confirmStatutory, statutory } from './services/statutory.ts';
export { PAYSLIP_EMAIL, confirmPayslipEmail, payslipAddressOf, payslipEmailCountsOf, payslipEmailJob, payslipEmailStatus, resendPayslipEmail } from './services/payslip-email.ts';
import type { Series } from '@radcore/lib-platform';
import { STATUTORY_PAYMENT_SERIES } from './services/statutory-payments.ts';

export { cancelOver, dues, payOver, paymentsPage } from './services/statutory-payments.ts';
export { settings } from './settings.ts';
export const series: readonly Series[] = [STATUTORY_PAYMENT_SERIES];
