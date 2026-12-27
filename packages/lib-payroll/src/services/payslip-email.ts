// The payslip email (ADR-014 §9, RAD-238): when a month's last payment makes it `paid`, the worker emails each person the link to
// their own payslip, and nobody else. The payload is the month's id, never an address or a token: the job makes each link in its
// transaction, mails it after that commits and records that it went. The text carries no figures (RC-049). A person with no
// address is skipped and named on the payroll screen. A retry or a second batch mails no one twice: a payslip whose mail went
// (`sentAt` at or after `queuedAt`) is left alone, and a link made for a try that never went out is revoked and replaced.
import { payrollMonths, payrollTx, payslipEmails, payslips } from '@radcore/db/payroll';
import { idString, type In, type Out } from '@radcore/lib-common';
import { confirmPayslipAddress, namesOf, payslipAddresses, payslipAddressView } from '@radcore/lib-hr';
import { AppError, createLink, defineJob, linkMaxDays, linkUrl, revokeLink, wrongStatus, type Ctx, type JobContract, type JobDefinition, type Mailer } from '@radcore/lib-platform';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { confirmPayslip, payslipAddress, payslipEmailCounts as countsRoute, payslipEmails as statusRoute, resendPayslip } from '../contract-payslips.ts';
import { PAYSLIP_LINK_DAYS } from '../settings.ts';
import { PATH, VIEW } from './payslips.ts';

const input = z.strictObject({ monthId: idString(), payslipId: idString().optional() });
/** `payslipId` set: that one payslip again (a resend); else the whole month. */
export const PAYSLIP_EMAIL: JobContract<z.output<typeof input>> = {
  name: 'payroll.payslip-email',
  principal: { kind: 'system', name: 'payslip-email', permissions: ['payroll:pay'] },
  input,
};

/** A second email of one payslip this soon is a second click. */
const REPEAT_MS = 5 * 60_000;
type Row = { queuedAt: Date | null; sentAt: Date | null; failure: string | null };
const wentOut = (r: Row) => r.sentAt !== null && (r.queuedAt === null || r.sentAt >= r.queuedAt);
const gone = () => new AppError('not_found', 'Not found');
type State = 'sent' | 'waiting' | 'no_address' | 'unconfirmed' | 'not_sent' | 'no_mail_account' | 'failed';
const stateOf = (r: Row | undefined): State => (r === undefined ? 'waiting' : wentOut(r) ? 'sent' : r.failure === 'no_mail_account' ? 'no_mail_account' : r.failure !== null ? 'failed' : r.queuedAt === null ? 'no_address' : 'waiting');

/** Each payslip's state now: what went, with a person who has no address told apart from one whose address isn't confirmed. */
async function statesOf(ctx: Ctx, slips: { id: string; employeeId: string }[], rows: Map<string, Row>): Promise<Map<string, State>> {
  const base = new Map(slips.map((s) => [s.id, stateOf(rows.get(s.id))]));
  const open = slips.filter((s) => base.get(s.id) === 'no_address');
  const address = await payslipAddresses(ctx, open.map((s) => s.employeeId));
  // Nothing queued: no usable address, one waiting for confirmation, or one now good that nobody has sent to yet.
  for (const s of open) { const a = address.get(s.employeeId); if (a?.unconfirmed === true) base.set(s.id, 'unconfirmed'); else if (a?.to != null) base.set(s.id, 'not_sent'); }
  return base;
}

type ToMail = { slipId: string; to: string; token: string; month: string };

/** The job's transaction: for each payslip still to go, a fresh link. */
async function makeLinks(ctx: Ctx, { monthId, payslipId }: z.output<typeof input>, live: boolean): Promise<ToMail[]> {
  if (!ctx.can('payroll:pay')) throw new AppError('forbidden', 'Not allowed');
  const tx = payrollTx(ctx);
  const [m] = await tx.select({ month: payrollMonths.month, status: payrollMonths.status }).from(payrollMonths).where(eq(payrollMonths.id, monthId)).for('update');
  // A month that isn't paid has no payslip a link can open.
  if (m?.status !== 'paid') return [];
  const slips = await tx.select({ id: payslips.id, employeeId: payslips.employeeId }).from(payslips)
    .where(and(eq(payslips.monthId, monthId), payslipId === undefined ? undefined : eq(payslips.id, payslipId)));
  const rows = new Map((await tx.select().from(payslipEmails).where(inArray(payslipEmails.payslipId, slips.map((s) => s.id)))).map((r) => [r.payslipId, r]));
  const address = await payslipAddresses(ctx, slips.map((s) => s.employeeId));
  const days = Math.min(ctx.settings.get(PAYSLIP_LINK_DAYS), ctx.settings.get(linkMaxDays));
  const out: ToMail[] = [];
  for (const s of slips) {
    const row = rows.get(s.id);
    if (row !== undefined && wentOut(row)) continue;
    const to = address.get(s.employeeId)?.to;
    if (to === undefined || to === null) {
      if (row === undefined) await tx.insert(payslipEmails).values({ payslipId: s.id });
      continue;
    }
    // No mail account: nothing goes, so nothing is recorded as sent, no link is made and the link already mailed is left as it is (and
    // its id kept, so a later resend revokes it); sending again works once one is set up.
    if (!live) {
      const set = { failure: 'no_mail_account' };
      await tx.insert(payslipEmails).values({ payslipId: s.id, ...set }).onConflictDoUpdate({ target: payslipEmails.payslipId, set });
      continue;
    }
    if (row?.linkId != null) await revokeLink(ctx, row.linkId);
    const link = await createLink(ctx, { action: VIEW, recordTable: 'payslips', recordId: s.id, expiresAt: new Date(Date.now() + days * 86_400_000) });
    const set = { queuedAt: new Date(), linkId: link.id, failure: null as string | null };
    await tx.insert(payslipEmails).values({ payslipId: s.id, ...set }).onConflictDoUpdate({ target: payslipEmails.payslipId, set });
    out.push({ slipId: s.id, to, token: link.token, month: m.month });
  }
  return out;
}

/** The worker's job, built at start with the mailer and PUBLIC_ORIGIN. A failed send is retried; the token is in the mail and nowhere else.
 * shortcut: a crash between a send and its record mails that person twice. */
export function payslipEmailJob({ mailer, publicOrigin }: { mailer: Mailer; publicOrigin: string }): JobDefinition {
  return defineJob(PAYSLIP_EMAIL, (ctx, i) => makeLinks(ctx, i, mailer.live !== false), { afterCommit: async (mails, again) => {
    // One failing send never stops the rest: it is recorded as failed (never the error's text, which can repeat the token), and the job
    // fails at the end so it retries only those not sent. The link's id is kept, so a resend revokes the link already mailed.
    let failedCount = 0;
    for (const { slipId, to, token, month } of mails) {
      const note = async (set: { sentAt: Date } | { failure: string }) => again(async (ctx) => {
        await payrollTx(ctx).update(payslipEmails).set(set).where(eq(payslipEmails.payslipId, slipId));
      });
      try {
        await mailer.send({ to, subject: `Your payslip for ${month}`, text: [`Your payslip for ${month} is ready. Open it with this link, which is only for you:`,
          '', linkUrl(publicOrigin, PATH, token), '', 'You can also open it from My work.', ''].join('\n') });
      } catch {
        failedCount++;
        await note({ failure: 'send_failed' });
        continue;
      }
      await note({ sentAt: new Date() });
    }
    if (failedCount > 0) throw new Error(`${failedCount} payslip emails were not sent`);
  }, failed: async (ctx, { monthId, payslipId }) => {
    // Every try failed: what is still to go shows as failed, with Send again.
    const tx = payrollTx(ctx);
    const slips = await tx.select({ id: payslips.id }).from(payslips).where(and(eq(payslips.monthId, monthId), payslipId === undefined ? undefined : eq(payslips.id, payslipId)));
    const stuck = (await tx.select().from(payslipEmails).where(inArray(payslipEmails.payslipId, slips.map((s) => s.id)))).filter((r) => !wentOut(r) && r.queuedAt !== null);
    if (stuck.length > 0) await tx.update(payslipEmails).set({ failure: 'send_failed' }).where(inArray(payslipEmails.id, stuck.map((r) => r.id)));
  } });
}

/** GET /payroll/months/:id/payslip-email-counts (payroll:pay): counts only, naming no one. */
export async function payslipEmailCountsOf(ctx: Ctx, { id }: In<typeof countsRoute>): Promise<Out<typeof countsRoute>> {
  if (!ctx.can('payroll:pay')) throw new AppError('forbidden', 'Not allowed');
  const tx = payrollTx(ctx);
  const slips = await tx.select({ id: payslips.id, employeeId: payslips.employeeId }).from(payslips).where(eq(payslips.monthId, id));
  const rows = new Map((await tx.select().from(payslipEmails).where(inArray(payslipEmails.payslipId, slips.map((s) => s.id)))).map((r) => [r.payslipId, r]));
  const out = { sent: 0, waiting: 0, noAddress: 0, notSent: 0 };
  const states = await statesOf(ctx, slips.map((s) => ({ id: s.id, employeeId: s.employeeId })), rows);
  for (const s of slips) {
    const state = states.get(s.id);
    if (state === 'sent') out.sent++;
    else if (state === 'no_address' || state === 'unconfirmed') out.noAddress++;
    else if (state === 'waiting') out.waiting++;
    else out.notSent++; // not_sent, failed, no_mail_account
  }
  return out;
}

/** GET /payroll/months/:id/payslip-emails (pay:read). */
export async function payslipEmailStatus(ctx: Ctx, { id }: In<typeof statusRoute>): Promise<Out<typeof statusRoute>> {
  if (!ctx.can('pay:read')) throw new AppError('forbidden', 'Not allowed');
  const tx = payrollTx(ctx);
  const slips = await tx.select({ id: payslips.id, employeeId: payslips.employeeId }).from(payslips).where(eq(payslips.monthId, id));
  const rows = new Map((await tx.select().from(payslipEmails).where(inArray(payslipEmails.payslipId, slips.map((s) => s.id)))).map((r) => [r.payslipId, r]));
  const who = await namesOf(ctx, slips.map((s) => s.employeeId));
  const states = await statesOf(ctx, slips, rows);
  const items = slips.map((s) => {
    const row = rows.get(s.id);
    const state = states.get(s.id) ?? 'waiting';
    return { id: s.id, employeeId: s.employeeId, code: who.get(s.employeeId)?.code ?? '', name: who.get(s.employeeId)?.name ?? '', state, sentAt: state === 'sent' ? row?.sentAt?.toISOString() ?? null : null };
  });
  return { items: items.toSorted((a, b) => a.code.localeCompare(b.code)) };
}

/** POST /payroll/payslips/:id/email (pay:read). The month's lock makes two clicks take turns; the second finds the first's `queuedAt`. */
export async function resendPayslipEmail(ctx: Ctx, { id }: In<typeof resendPayslip>): Promise<Out<typeof resendPayslip>> {
  if (!ctx.can('pay:read')) throw new AppError('forbidden', 'Not allowed');
  const tx = payrollTx(ctx);
  const [slip] = await tx.select({ monthId: payslips.monthId, employeeId: payslips.employeeId }).from(payslips).where(eq(payslips.id, id));
  if (slip === undefined) throw gone();
  const [m] = await tx.select({ status: payrollMonths.status }).from(payrollMonths).where(eq(payrollMonths.id, slip.monthId)).for('update');
  if (m?.status !== 'paid') throw wrongStatus('payroll month', m?.status ?? 'missing', 'emailed: its payslips go out once it is paid');
  const address = (await payslipAddresses(ctx, [slip.employeeId])).get(slip.employeeId);
  if (address?.unconfirmed === true) throw new AppError('address_not_confirmed', 'This person’s address isn’t confirmed: confirm it first');
  if (address?.to == null) throw new AppError('no_email', 'This person has no email address: add one on their employee page');
  const [row] = await tx.select().from(payslipEmails).where(eq(payslipEmails.payslipId, id));
  if (row?.failure == null && row?.queuedAt != null && Date.now() - row.queuedAt.getTime() < REPEAT_MS) throw new AppError('emailed_recently', 'This payslip was emailed a few minutes ago');
  const set = { queuedAt: new Date(), failure: null };
  await tx.insert(payslipEmails).values({ payslipId: id, ...set }).onConflictDoUpdate({ target: payslipEmails.payslipId, set });
  await ctx.jobs.send(PAYSLIP_EMAIL, { monthId: slip.monthId, payslipId: id });
  return {};
}

/** GET /payroll/employees/:id/payslip-address (pay:read): the address on file, whole, for whoever confirms it. */
export async function payslipAddressOf(ctx: Ctx, { id }: In<typeof payslipAddress>): Promise<Out<typeof payslipAddress>> {
  if (!ctx.can('pay:read')) throw new AppError('forbidden', 'Not allowed');
  return payslipAddressView(ctx, id);
}

/** POST /payroll/employees/:id/payslip-email/confirm (pay:read): trusts the address that was seen, if it is still the one on file. */
export async function confirmPayslipEmail(ctx: Ctx, { id, address }: In<typeof confirmPayslip>): Promise<Out<typeof confirmPayslip>> {
  if (!ctx.can('pay:read')) throw new AppError('forbidden', 'Not allowed');
  await confirmPayslipAddress(ctx, id, address);
  return {};
}
