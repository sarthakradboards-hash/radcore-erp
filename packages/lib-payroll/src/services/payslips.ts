// Payslips and the bank list (ADR-014 §9, RAD-218): a paid month's payslip is read by link or printed, a person finds
// their own in My work, and pay:read downloads the month's bank list. A payslip that isn't yours and isn't a link's is
// not_found (it leaks nothing); the payslip's figures reach a person only as their own, never the employer's side.
import { bankAccounts, payrollMonths, payrollTx, payslips } from '@radcore/db/payroll';
import { getCompanyProfile } from '@radcore/lib-accounts';
import { dec, formatMoney, roundMoney, sum } from '@radcore/lib-common';
import { mine, namesOf } from '@radcore/lib-hr';
import { AppError, createLink, type Ctx, linkMaxDays, linkRecord, linkUrl, listLinks, type PrintBlock, type PrintDef, revokeLink, today, wrongStatus } from '@radcore/lib-platform';
import { and, desc, eq, inArray, lte, ne } from 'drizzle-orm';
import type { z } from 'zod';
import type { bankList, listPayslipLinks, myPayslips, revokePayslipLink, sharePayslip, viewPayslipLink } from '../contract-payslips.ts';
import { PAYSLIP_LINK_DAYS } from '../settings.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;

export const VIEW = 'payroll.payslip';
export const PATH = '/l/payslip';
const DAY = 86_400_000;
const gone = () => new AppError('not_found', 'Not found');

type Slip = Out<typeof viewPayslipLink>;

/** A payslip and its month's status as a payslip view; the caller has decided it may be seen. */
async function viewOf(ctx: Ctx, id: string): Promise<{ view: Slip; employeeId: string; status: string }> {
  const [r] = await payrollTx(ctx).select({ s: payslips, month: payrollMonths.month, status: payrollMonths.status }).from(payslips)
    .innerJoin(payrollMonths, eq(payrollMonths.id, payslips.monthId)).where(eq(payslips.id, id));
  if (r === undefined) throw gone();
  const who = (await namesOf(ctx, [r.s.employeeId])).get(r.s.employeeId);
  const { company } = await getCompanyProfile(ctx);
  const { s } = r;
  return { employeeId: s.employeeId, status: r.status, view: { month: r.month, company: company?.legalName ?? null, code: who?.code ?? '', name: who?.name ?? '',
    paidDays: String(s.paidHalves / 2), basic: s.basic, hra: s.hra, otherAllowances: s.otherAllowances, adjustment: s.adjustment, encashment: s.encashment,
    adjustmentReason: s.adjustmentReason, tds: s.tds, advanceRecovered: s.advanceRecovered, pfEmployee: s.pfEmployee, esicEmployee: s.esicEmployee,
    pt: s.pt, lwfEmployee: s.lwfEmployee, net: s.net } };
}

/** Your own payslip of a paid month; anything else is not_found. */
async function ownSlip(ctx: Ctx, id: string) {
  const r = await viewOf(ctx, id);
  if (r.status !== 'paid' || r.employeeId !== (await mine(ctx))?.id) throw gone();
  return r;
}

/** GET /me/payslips. */
export async function myPayslipList(ctx: Ctx): Promise<Out<typeof myPayslips>> {
  const me = await mine(ctx);
  if (me === undefined) return { linked: false, items: [] };
  const rows = await payrollTx(ctx).select({ id: payslips.id, month: payrollMonths.month, net: payslips.net }).from(payslips)
    .innerJoin(payrollMonths, eq(payrollMonths.id, payslips.monthId))
    .where(and(eq(payslips.employeeId, me.id), eq(payrollMonths.status, 'paid'))).orderBy(desc(payrollMonths.month));
  return { linked: true, items: rows };
}

/** POST /me/payslips/:id/links. */
export async function sharePayslipLink(ctx: Ctx, { id }: In<typeof sharePayslip>): Promise<Out<typeof sharePayslip>> {
  await ownSlip(ctx, id);
  const expiresAt = new Date(Date.now() + Math.min(ctx.settings.get(PAYSLIP_LINK_DAYS), ctx.settings.get(linkMaxDays)) * DAY);
  const link = await createLink(ctx, { action: VIEW, recordTable: 'payslips', recordId: id, expiresAt });
  return { id: link.id, token: link.token, path: linkUrl('', PATH, link.token), expiresAt: expiresAt.toISOString() };
}

/** GET /me/payslips/:id/links. */
export async function payslipLinks(ctx: Ctx, { id }: In<typeof listPayslipLinks>) {
  await ownSlip(ctx, id);
  return { items: (await listLinks(ctx, VIEW, id)).map((l) => ({ id: l.id, expiresAt: l.expiresAt.toISOString(),
    revokedAt: l.revokedAt?.toISOString() ?? null, createdAt: l.createdAt.toISOString() })) };
}

/** DELETE /me/payslips/:id/links/:linkId. */
export async function revokePayslipLinkNow(ctx: Ctx, { id, linkId }: In<typeof revokePayslipLink>): Promise<Out<typeof revokePayslipLink>> {
  await ownSlip(ctx, id);
  if (!(await listLinks(ctx, VIEW, id)).some((l) => l.id === linkId)) throw gone();
  await revokeLink(ctx, linkId);
  return {};
}

/** POST /l/payslip: the link's own payslip, while its month stays paid. */
export async function payslipByLink(ctx: Ctx): Promise<Out<typeof viewPayslipLink>> {
  const r = await viewOf(ctx, linkRecord(ctx, VIEW));
  if (r.status !== 'paid') throw gone();
  return r.view;
}

const LINES = (v: Slip): [string, string][] => [['Basic', v.basic], ['HRA', v.hra], ['Other allowances', v.otherAllowances], ['Adjustment', v.adjustment], ['Leave paid out', v.encashment],
  ['TDS', v.tds], ['Advance recovered', v.advanceRecovered], ['PF', v.pfEmployee], ['ESIC', v.esicEmployee], ['Professional tax', v.pt], ['LWF', v.lwfEmployee]];

/** GET /payroll/payslips/:id/pdf: anyone's with pay:read; otherwise your own, once its month is paid. */
export const payslipPrint: PrintDef<Slip & { id: string }> = {
  read: async (ctx, id) => ({ id, ...(ctx.can('pay:read') ? await viewOf(ctx, id) : await ownSlip(ctx, id)).view }),
  title: (v) => `Payslip ${v.month} ${v.code}`,
  layout: (v) => {
    const blocks: PrintBlock[] = [
      ...(v.company === null ? [] : [{ kind: 'text', text: v.company, bold: true, align: 'center' } as const]),
      { kind: 'heading', text: `Payslip for ${v.month}` },
      { kind: 'pairs', rows: [['Employee', `${v.name} (${v.code})`], ['Paid days', v.paidDays]] },
      { kind: 'table', columns: [{ label: 'Item', share: 3 }, { label: 'Amount', share: 1, align: 'right' }],
        rows: LINES(v).filter(([, x]) => !dec(x).isZero()).map(([k, x]) => [k, formatMoney(x)]) },
      { kind: 'totals', rows: [{ label: 'Net pay', value: formatMoney(v.net), strong: true }] },
    ];
    return blocks;
  },
  // No looks here: the route logs the print's own table once (RAD-219).
};

/** GET /payroll/months/:id/bank-list (pay:read): who is paid by transfer, to which account, and how much. */
export async function bankListOf(ctx: Ctx, { id }: In<typeof bankList>): Promise<Out<typeof bankList>> {
  const tx = payrollTx(ctx);
  const [m] = await tx.select().from(payrollMonths).where(eq(payrollMonths.id, id));
  if (m === undefined) throw gone();
  if (m.status === 'open') throw wrongStatus('payroll month', m.status, 'listed for the bank');
  const slips = await tx.select().from(payslips).where(and(eq(payslips.monthId, id), ne(payslips.net, '0')));
  const who = await namesOf(ctx, slips.map((s) => s.employeeId));
  // The account in force now, not at the month's end: pay goes to the latest approved account, so a changed one isn't sent the old.
  const accounts = await tx.select().from(bankAccounts).where(and(inArray(bankAccounts.employeeId, slips.map((s) => s.employeeId)),
    eq(bankAccounts.status, 'approved'), lte(bankAccounts.fromDate, today()))).orderBy(desc(bankAccounts.fromDate), desc(bankAccounts.id)); // ux_bank_accounts_date already bars two on a date; the id makes the order total
  const items = [], skipped = [];
  for (const s of slips.toSorted((a, b) => (who.get(a.employeeId)?.code ?? '').localeCompare(who.get(b.employeeId)?.code ?? ''))) {
    const a = accounts.find((x) => x.employeeId === s.employeeId);
    const person = { code: who.get(s.employeeId)?.code ?? '', name: who.get(s.employeeId)?.name ?? '' };
    if (a === undefined) skipped.push(person);
    else items.push({ id: a.id, ...person, holder: a.holder, accountNumber: a.accountNumber, ifsc: a.ifsc, net: s.net, paid: s.batchId !== null });
  }
  return { month: m.month, total: roundMoney(sum(items.map((i) => i.net))), items, skipped };
}
