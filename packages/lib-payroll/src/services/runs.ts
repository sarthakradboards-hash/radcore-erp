// The payroll month (ADR-014 §6, §7, RAD-216): prepare works out every payslip from the register, leave and salary and asks
// for a second person's approval; approving posts the month's entry and closes the month's days; reopening reverses it;
// paying records batches (the payslip emails are queued when it makes the month paid). Sums are lib-common Decimal, to paise once per figure.
//   locks (ADR-014 §6): the period FOR SHARE → the payroll month → the series → the entry. // shortcut: no final month yet (H5); the payslip link and bank list are payslips.ts (P3).
import { payrollBatches, payrollMonths, payrollTx, payslips, salaryAdvances, salaryHistory } from '@radcore/db/payroll';
import { holdPeriod, JOURNAL_SERIES, moneyAccountRefusal, postEntry, reverseEntry } from '@radcore/lib-accounts';
import { dec, period, roundMoney, sum } from '@radcore/lib-common';
import { employeeProfile, encashableHalves, exitOf, namesOf, paidDaysOf, RULES_CONFIRMED, setMonthClosed, settings as hrSettings, signInOf,
  LATES_PER_HALF_DAY, WEEKLY_OFF, WEEKLY_OFF_NEEDS_PRESENCE } from '@radcore/lib-hr';
import { AppError, holdSeries, principalId, requestApproval, today, type ApprovalSpec, type Ctx } from '@radcore/lib-platform';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { getPayrollMonth, giveAdvance, listPayrollMonths, payMonth, prepareFinal, prepareMonth, reopenMonth } from '../contract-runs.ts';
import { ENCASH_DIVISOR, MIN_BATCH, settings as payrollSettings } from '../settings.ts';
import { PAYSLIP_EMAIL } from './payslip-email.ts';
import { loadRates, NO_STATUTORY, refuseIfPaidOver, type Statutory, statutoryFor } from './statutory.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;
type Rules = Record<string, unknown>;

const rule = <T>(rules: Rules, def: { key: string; fallback: T }): T => (def.key in rules ? rules[def.key] as T : def.fallback);
const days = (halves: number) => String(halves / 2);

/** The hr.* and payroll.* settings as they stand now, copied onto a month when it's first prepared. */
const rulesNow = (ctx: Ctx): Rules => Object.fromEntries([...hrSettings, ...payrollSettings].map((d) => [d.key, ctx.settings.get(d)]));

/** The pay of a month for one person: each paid day earns 1/(the month's calendar days) of the salary in force that day (RC-100). */
function earn(salary: readonly { fromDate: string; basic: string; hra: string; otherAllowances: string }[],
  paid: readonly { day: string; halves: number }[], basis: number) {
  let basic = dec('0'); let hra = dec('0'); let other = dec('0');
  for (const { day, halves } of paid) {
    if (halves === 0) continue;
    const s = salary.findLast((r) => r.fromDate <= day);
    if (s === undefined) continue;
    const per = (monthly: string) => dec(monthly).times(halves).div(2).div(basis);
    basic = basic.plus(per(s.basic)); hra = hra.plus(per(s.hra)); other = other.plus(per(s.otherAllowances));
  }
  return { basic: roundMoney(basic), hra: roundMoney(hra), otherAllowances: roundMoney(other) };
}

type Slip = typeof payslips.$inferSelect;
type Month = typeof payrollMonths.$inferSelect;
type Given = { employeeId: string; tds: string; adjustment: string; reason?: string | undefined };

/** Every eligible person's payslip for the month, from the register, leave and salary, keeping each one's entered TDS and adjustment unless given. */
async function work(ctx: Ctx, row: Month, kept: ReadonlyMap<string, Slip>, given: ReadonlyMap<string, Given>) {
  const tx = payrollTx(ctx);
  const { end } = period(`${row.month}-01`);
  const rules = row.rules;
  const basis = Number(end.slice(8)); // calendar days only (ADR-014 §6): a fixed basis would pay a full month despite absences
  // A final settlement is one switched-off person paid to their last day, their advances taken in full (ADR-014 §10).
  const final = row.employeeId !== null && row.through !== null ? { employeeId: row.employeeId, through: row.through } : undefined;
  const all = await paidDaysOf(ctx, row.month, { weeklyOff: rule(rules, WEEKLY_OFF), latesPerHalfDay: rule(rules, LATES_PER_HALF_DAY),
    weeklyOffNeedsPresence: rule(rules, WEEKLY_OFF_NEEDS_PRESENCE) }, final);
  // Whoever has a final settlement for this month is paid by it alone (RAD-219): one still switched on would otherwise be paid twice.
  const settled = final !== undefined ? new Set<string>() : new Set((await tx.select({ id: payrollMonths.employeeId }).from(payrollMonths)
    .where(and(eq(payrollMonths.month, row.month), isNotNull(payrollMonths.employeeId)))).map((m) => m.id));
  const worked = all.filter((w) => !settled.has(w.employeeId));
  // A paid regular month never reopens, so the final doesn't pay its days again: it settles leave and advances, and says what was overpaid.
  let overpaid = 0;
  if (final !== undefined) {
    for (const m of await regularMonths(ctx, row.month, final.employeeId)) {
      if (!m.partPaid) continue;
      if (m.month !== row.month) overpaid += m.halves;
      else for (const w of worked) {
        overpaid += Math.max(0, m.halves - w.halves.reduce((n, h) => n + h.halves, 0));
        w.halves = [];
      }
    }
  }
  const ids = worked.map((w) => w.employeeId);
  const salaries = ids.length === 0 ? [] : await tx.select().from(salaryHistory)
    .where(and(inArray(salaryHistory.employeeId, ids), eq(salaryHistory.status, 'approved'), lte(salaryHistory.fromDate, end)))
    .orderBy(asc(salaryHistory.fromDate));
  const recovery = await recoveries(ctx, ids, row.id, final?.through ?? end, final === undefined ? undefined : row.month);
  const rates = await loadRates(ctx);
  const who = await namesOf(ctx, ids);
  const unchecked = new Set<string>();
  const without: string[] = [];
  const values: (typeof payslips.$inferInsert)[] = [];
  let left = dec('0');
  for (const w of worked) {
    const salary = salaries.filter((s) => s.employeeId === w.employeeId);
    if (salary.length === 0) {
      without.push(`${w.code} ${w.name}`);
      if (final !== undefined) left = left.plus(recovery.get(w.employeeId) ?? '0');
      continue;
    }
    const g = given.get(w.employeeId); const k = kept.get(w.employeeId);
    const tds = g?.tds ?? k?.tds ?? '0';
    const adjustment = g?.adjustment ?? k?.adjustment ?? '0';
    const reason = g === undefined ? k?.adjustmentReason ?? null : (g.reason ?? '') === '' ? null : g.reason ?? null;
    if (!dec(adjustment).eq(0) && reason === null) throw new AppError('reason_needed', `Say why ${w.code} has an adjustment`);
    const e = earn(salary, w.halves, basis);
    const st = statutoryFor(rates, { month: row.month, end, state: who.get(w.employeeId)?.workState ?? null, joinedOn: who.get(w.employeeId)?.joinedOn ?? null,
      epsMember: who.get(w.employeeId)?.epsMember ?? true, ptExempt: who.get(w.employeeId)?.ptExempt ?? false, adjustment, ...e, salary });
    for (const u of st.unchecked) unchecked.add(u);
    const taken = sum([st.figures.pfEmployee, st.figures.esicEmployee, st.figures.pt, st.figures.lwfEmployee]);
    // Leave paid out at the last basic: no statutory wage, so it is added after the deductions are worked.
    const encashment = final === undefined ? '0' : roundMoney(dec(salary.findLast((r) => r.fromDate <= final.through)?.basic ?? '0')
      .times(await encashableHalves(ctx, w.employeeId, final.through)).div(2).div(rule(rules, ENCASH_DIVISOR)));
    const available = sum([e.basic, e.hra, e.otherAllowances, adjustment, encashment]).minus(tds).minus(taken);
    if (available.lt(0)) throw new AppError('pay_short', `${w.code}’s deductions are more than their pay`);
    const advance = roundMoney(dec(recovery.get(w.employeeId) ?? '0').lt(available) ? dec(recovery.get(w.employeeId) ?? '0') : available);
    if (final !== undefined) left = left.plus(dec(recovery.get(w.employeeId) ?? '0').minus(advance));
    values.push({ monthId: row.id, employeeId: w.employeeId, paidHalves: w.halves.reduce((n, h) => n + h.halves, 0), ...e, adjustment, encashment,
      adjustmentReason: reason, tds, advanceRecovered: advance, ...st.figures, net: roundMoney(available.minus(advance)) });
  }
  return { values, without, unchecked: [...unchecked], advanceLeft: roundMoney(left), overpaidDays: days(overpaid) };
}

/** POST /payroll/months: works the month out again, keeping each person's entered TDS and adjustment unless given. */
export async function prepare(ctx: Ctx, { month, inputs = [] }: In<typeof prepareMonth>): Promise<Out<typeof prepareMonth>> {
  if (!ctx.can('pay:read')) throw new AppError('pay_read_needed', 'You need pay-reading rights to prepare a payroll month');
  const { end } = period(`${month}-01`);
  if (end >= today()) throw new AppError('month_not_ended', 'A month is run after it ends');
  const { id, count, without } = await run(ctx, month, null, null, inputs);
  return { id, count, without };
}

/** POST /payroll/finals: the leaver's own `final` month, paid to their last day, once that day has passed. */
export async function prepareLeaver(ctx: Ctx, { employeeId, tds, adjustment, reason }: In<typeof prepareFinal>): Promise<Out<typeof prepareFinal>> {
  if (!ctx.can('pay:read')) throw new AppError('pay_read_needed', 'You need pay-reading rights to prepare a payroll month');
  const exit = await exitOf(ctx, employeeId);
  if (exit === null || exit.lastDay >= today() || exit.active) throw new AppError('no_exit', 'Record their exit first: a final settlement is run once their last day has passed and they are switched off');
  // A month from the exit month on that is approved with nobody paid can still be reopened: it must be, or be paid first. The
  // lock makes such a month's approval and this take turns.
  if ((await regularMonths(ctx, exit.lastDay.slice(0, 7), employeeId, true)).some((m) => m.status === 'approved' && !m.partPaid)) {
    throw new AppError('already_paid', 'Reopen that month, or finish paying it, then prepare the final settlement');
  }
  const inputs = tds === undefined && adjustment === undefined ? [] : [{ employeeId, tds: tds ?? '0', adjustment: adjustment ?? '0', reason }];
  return run(ctx, exit.lastDay.slice(0, 7), employeeId, exit.lastDay, inputs);
}

/** The regular months from `from` on that pay this person some days. */
async function regularMonths(ctx: Ctx, from: string, employeeId: string, lock = false) {
  const tx = payrollTx(ctx);
  const q = tx.select({ id: payrollMonths.id, month: payrollMonths.month, status: payrollMonths.status }).from(payrollMonths)
    .where(and(gte(payrollMonths.month, from), isNull(payrollMonths.employeeId))).orderBy(asc(payrollMonths.month));
  const months = lock ? await q.for('update') : await q;
  if (months.length === 0) return [];
  const slips = await tx.select({ monthId: payslips.monthId, employeeId: payslips.employeeId, halves: payslips.paidHalves, batchId: payslips.batchId }).from(payslips)
    .where(inArray(payslips.monthId, months.map((m) => m.id)));
  return months.map((m) => ({ ...m, halves: slips.find((p) => p.monthId === m.id && p.employeeId === employeeId)?.halves ?? 0,
    partPaid: m.status === 'paid' || slips.some((p) => p.monthId === m.id && p.batchId !== null) })).filter((m) => m.halves > 0);
}

async function run(ctx: Ctx, month: string, employeeId: string | null, through: string | null, inputs: readonly Given[]) {
  const tx = payrollTx(ctx);
  let [row] = await tx.select().from(payrollMonths).where(employeeId === null ? and(eq(payrollMonths.month, month), isNull(payrollMonths.employeeId)) : eq(payrollMonths.employeeId, employeeId)).for('update');
  const me = principalId(ctx.principal);
  if (row !== undefined && row.status !== 'open') throw new AppError('month_not_open', 'This month is approved: reopen it to run it again');
  if (row === undefined) {
    [row] = await tx.insert(payrollMonths).values({ month, kind: employeeId === null ? 'regular' : 'final', employeeId, through, rules: rulesNow(ctx), preparedBy: me, preparers: [me] }).returning();
  } else await tx.update(payrollMonths).set({ preparedBy: me, preparers: [...new Set([...row.preparers, me])] }).where(eq(payrollMonths.id, row.id));
  if (row === undefined) throw new Error('the insert returned no row');
  const before = await tx.select().from(payslips).where(eq(payslips.monthId, row.id));
  const { values, without, advanceLeft, overpaidDays } = await work(ctx, row, new Map(before.map((p) => [p.employeeId, p])), new Map(inputs.map((i) => [i.employeeId, i])));
  for (const v of values) await tx.insert(payslips).values(v).onConflictDoUpdate({ target: [payslips.monthId, payslips.employeeId], set: v });
  // Someone no longer eligible (switched off since the last run) keeps no pay.
  const done = new Set(values.map((v) => v.employeeId));
  for (const p of before.filter((b) => !done.has(b.employeeId))) {
    await tx.update(payslips).set({ paidHalves: 0, basic: '0', hra: '0', otherAllowances: '0', adjustment: '0', encashment: '0', adjustmentReason: null, tds: '0', advanceRecovered: '0', ...NO_STATUTORY, net: '0' })
      .where(eq(payslips.id, p.id));
  }
  await requestApproval(ctx, monthSpec, row.id);
  return { id: row.id, count: done.size, without, advanceLeft, overpaidDays };
}

/** The ten statutory figures of a payslip, typed. */
const statutoryOf = (s: Slip): Statutory => ({ pfEmployee: s.pfEmployee, esicEmployee: s.esicEmployee, pt: s.pt, lwfEmployee: s.lwfEmployee, pfEpf: s.pfEpf,
  pfEps: s.pfEps, pfEdli: s.pfEdli, pfAdmin: s.pfAdmin, esicEmployer: s.esicEmployer, lwfEmployer: s.lwfEmployer });
const FIGURES = ['basic', 'hra', 'otherAllowances', 'encashment', 'advanceRecovered', 'pfEmployee', 'esicEmployee', 'pt', 'lwfEmployee', 'pfEpf', 'pfEps', 'pfEdli',
  'pfAdmin', 'esicEmployer', 'lwfEmployer', 'net'] as const;

/** The payslips as prepared against what the register, leave, salaries and statutory rows say now: a change since means
 * prepare it again. Returns what the statutory rows still lack (unconfirmed or missing), which stops an approval. */
async function refuseIfStale(ctx: Ctx, row: Month, slips: readonly Slip[]): Promise<string[]> {
  const stale = new AppError('prepare_stale', 'Attendance, leave, pay or the statutory rates changed since this month was prepared: prepare it again');
  let now;
  try { now = await work(ctx, row, new Map(slips.map((p) => [p.employeeId, p])), new Map()); } catch (e) { if (e instanceof AppError) throw stale; throw e; }
  const byId = new Map(now.values.map((v) => [v.employeeId, v]));
  for (const p of slips) {
    const v = byId.get(p.employeeId);
    if (v === undefined ? p.paidHalves !== 0 || FIGURES.some((k) => !dec(p[k]).eq(0)) : v.paidHalves !== p.paidHalves || FIGURES.some((k) => !dec(String(v[k])).eq(p[k]))) throw stale;
  }
  if (now.values.some((v) => !slips.some((p) => p.employeeId === v.employeeId))) throw stale;
  return now.unchecked;
}

/**
 * What each person's advances recover this month: each advance's per-month amount, up to what's left of it, first given
 * first. What's left comes from what any other prepared month already recovers, taken off the oldest advances first, so an
 * instalment is never taken twice by two months open at once. A final (`leaving`, its month) takes all of it, and doesn't count
 * an open regular month from its month on: that month still holds the leaver's old slip, which running it again zeroes.
 */
async function recoveries(ctx: Ctx, ids: readonly string[], monthId: string, end: string, leaving: string | undefined): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const tx = payrollTx(ctx);
  const given = await tx.select().from(salaryAdvances).where(and(inArray(salaryAdvances.employeeId, [...ids]), leaving !== undefined ? undefined : lte(salaryAdvances.givenOn, end)))
    .orderBy(asc(salaryAdvances.givenOn), asc(salaryAdvances.id));
  if (given.length === 0) return out;
  const counted = await tx.select({ employeeId: payslips.employeeId, back: payslips.advanceRecovered, month: payrollMonths.month, status: payrollMonths.status, final: payrollMonths.employeeId }).from(payslips)
    .innerJoin(payrollMonths, eq(payrollMonths.id, payslips.monthId))
    .where(and(inArray(payslips.employeeId, [...ids]), ne(payrollMonths.id, monthId)));
  const earlier = leaving === undefined ? counted : counted.filter((e) => !(e.status === 'open' && e.final === null && e.month >= leaving));
  for (const id of new Set(given.map((g) => g.employeeId))) {
    let back = sum(earlier.filter((e) => e.employeeId === id).map((e) => e.back));
    let take = dec('0');
    for (const a of given.filter((g) => g.employeeId === id)) {
      const owed = dec(a.amount).minus(back.gt(a.amount) ? dec(a.amount) : back);
      back = back.minus(back.gt(a.amount) ? dec(a.amount) : back);
      take = take.plus(leaving !== undefined || owed.lt(a.perMonth) ? owed : dec(a.perMonth));
    }
    out.set(id, roundMoney(take));
  }
  return out;
}

const lastDay = async (ctx: Ctx, id: string): Promise<string> => {
  const [m] = await payrollTx(ctx).select({ month: payrollMonths.month, through: payrollMonths.through }).from(payrollMonths).where(eq(payrollMonths.id, id));
  if (m === undefined) throw new AppError('not_found', 'There is no such payroll month');
  return m.through ?? period(`${m.month}-01`).end;
};

/** What the approver approves: every figure of every payslip, and the rules the month used (ADR-014 §6, RC-035). */
export const monthSpec: ApprovalSpec = {
  kind: 'payroll-month', table: 'payroll_months', parts: ['payslips'],
  // Reopening writes approved_by (to null) and the reason; it makes no figure, so its author may approve the re-run.
  notAChange: (changed) => 'reopened_because' in changed && !('prepared_by' in changed),
  async version(ctx, id, { forUpdate }) {
    if (!ctx.can('pay:read')) return null; // D-20: nobody sees pay they can't read (a decision is refused in lockFirst)
    const tx = payrollTx(ctx);
    const q = tx.select().from(payrollMonths).where(eq(payrollMonths.id, id));
    const [m] = forUpdate ? await q.for('update') : await q;
    if (m === undefined) return null;
    const slips = await tx.select().from(payslips).where(eq(payslips.monthId, id)).orderBy(asc(payslips.employeeId));
    const who = await namesOf(ctx, slips.map((s) => s.employeeId));
    return { month: m.month, kind: m.kind, rules: m.rules as Record<string, string>, payslips: slips.map((s) => ({ employeeId: s.employeeId,
      code: who.get(s.employeeId)?.code ?? '', name: who.get(s.employeeId)?.name ?? '', paidDays: days(s.paidHalves), basic: s.basic, hra: s.hra,
      otherAllowances: s.otherAllowances, adjustment: s.adjustment, encashment: s.encashment, adjustmentReason: s.adjustmentReason, tds: s.tds,
      advanceRecovered: s.advanceRecovered, ...statutoryOf(s), net: s.net })) };
  },
  async lockFirst(ctx, id) {
    if (!ctx.can('pay:read')) throw new AppError('pay_read_needed', 'You need pay-reading rights to approve a payroll month');
    // Anyone who prepared it, in any run, never approves it (the engine sees only those since the last approval).
    const [m] = await payrollTx(ctx).select({ preparers: payrollMonths.preparers }).from(payrollMonths).where(eq(payrollMonths.id, id));
    if (m?.preparers.includes(principalId(ctx.principal)) === true) throw new AppError('own_request', 'You prepared this month, so someone else must decide it');
    await holdPeriod(ctx, await lastDay(ctx, id));
  },
  async approved(ctx, id) {
    if (!ctx.settings.get(RULES_CONFIRMED)) throw new AppError('rules_unchecked', 'The pay rules haven’t been confirmed yet: an admin sets them as checked first');
    const tx = payrollTx(ctx);
    const [m] = await tx.select().from(payrollMonths).where(eq(payrollMonths.id, id));
    if (m === undefined) throw new AppError('not_found', 'There is no such payroll month');
    const slips = await tx.select().from(payslips).where(eq(payslips.monthId, id));
    // Close the month's days first, so a correction waits behind this approval, then check nothing moved since it was prepared.
    await setMonthClosed(ctx, m.month, true, m.employeeId ?? undefined);
    const unchecked = await refuseIfStale(ctx, m, slips);
    if (unchecked.length > 0) throw new AppError('statutory_unchecked', `These statutory rates aren’t confirmed or are missing: ${unchecked.join(', ')}`);
    const total = (pick: (s: (typeof slips)[number]) => string) => roundMoney(sum(slips.map(pick)));
    const net = total((s) => s.net); const tds = total((s) => s.tds); const advance = total((s) => s.advanceRecovered);
    const pfPayable = total((s) => sum([s.pfEmployee, s.pfEpf, s.pfEps, s.pfEdli, s.pfAdmin]).toString());
    const pfEmployer = total((s) => sum([s.pfEpf, s.pfEps, s.pfEdli, s.pfAdmin]).toString());
    const esicPayable = total((s) => sum([s.esicEmployee, s.esicEmployer]).toString()); const esicEmployer = total((s) => s.esicEmployer);
    const pt = total((s) => s.pt); const lwfPayable = total((s) => sum([s.lwfEmployee, s.lwfEmployer]).toString()); const lwfEmployer = total((s) => s.lwfEmployer);
    // Salaries is the gross earned (what was paid out, what was held back) plus the employer's LWF; the employer's PF and ESIC have their own accounts.
    const held = total((s) => sum([s.pfEmployee, s.esicEmployee, s.pt, s.lwfEmployee]).toString());
    const salaries = roundMoney(dec(net).plus(tds).plus(advance).plus(held).plus(lwfEmployer));
    let entryId: string | null = null;
    if (dec(salaries).plus(pfEmployer).plus(esicEmployer).gt(0)) {
      await holdSeries(ctx, [JOURNAL_SERIES]);
      const posted = await postEntry(ctx, { kind: 'payroll', businessDate: m.through ?? period(`${m.month}-01`).end, // A fresh source id each time: a reopened month posts again, and an entry's source is unique (ADR-006 §7); the month names its entry.
        source: { table: 'payroll_months', id: randomUUID() },
        lines: [{ account: { system: 'salaries' }, debit: salaries },
          ...([['employer_pf', pfEmployer, 'debit'], ['employer_esic', esicEmployer, 'debit'], ['salaries_payable', net, 'credit'], ['tds_payable', tds, 'credit'],
            ['staff_advances', advance, 'credit'], ['pf_payable', pfPayable, 'credit'], ['esic_payable', esicPayable, 'credit'], ['pt_payable', pt, 'credit'],
            ['lwf_payable', lwfPayable, 'credit']] as const).filter(([, v]) => dec(v).gt(0))
            .map(([key, v, side]) => ({ account: { system: key }, [side]: v })) ] });
      entryId = posted.id;
    }
    await tx.update(payrollMonths).set({ status: 'approved', approvedBy: principalId(ctx.principal), approvers: [...new Set([...m.approvers, principalId(ctx.principal)])], entryId })
      .where(eq(payrollMonths.id, id));
  },
};

/** POST /payroll/months/:id/reopen. */
export async function reopen(ctx: Ctx, { id, reason }: In<typeof reopenMonth>): Promise<Out<typeof reopenMonth>> {
  const end = await lastDay(ctx, id);
  await holdPeriod(ctx, end);
  const tx = payrollTx(ctx);
  const [m] = await tx.select().from(payrollMonths).where(eq(payrollMonths.id, id)).for('update');
  if (m === undefined) throw new AppError('not_found', 'There is no such payroll month');
  if (m.status !== 'approved') throw new AppError('month_not_approved', m.status === 'paid' ? 'A paid month never reopens: correct it in the next run' : 'Only an approved month reopens');
  // Once any batch is paid the money is out: the month counts as paid for this rule.
  const [paidOut] = await tx.select({ id: payslips.id }).from(payslips).where(and(eq(payslips.monthId, id), isNotNull(payslips.batchId))).limit(1);
  if (paidOut !== undefined) throw new AppError('month_part_paid', 'Some of this month is already paid, so it can’t be reopened');
  await refuseIfPaidOver(ctx, m.month);
  if (m.entryId !== null) {
    await holdSeries(ctx, [JOURNAL_SERIES]);
    await reverseEntry(ctx, { entryId: m.entryId, businessDate: end, reason });
  }
  await tx.update(payrollMonths).set({ status: 'open', approvedBy: null, reopenedBecause: reason }).where(eq(payrollMonths.id, id));
  await setMonthClosed(ctx, m.month, false, m.employeeId ?? undefined);
  return {};
}

/** POST /payroll/months/:id/payments. */
export async function pay(ctx: Ctx, { id, accountId, payslipIds }: In<typeof payMonth>): Promise<Out<typeof payMonth>> {
  await holdPeriod(ctx, today());
  const tx = payrollTx(ctx);
  const [m] = await tx.select().from(payrollMonths).where(eq(payrollMonths.id, id)).for('update');
  if (m === undefined) throw new AppError('not_found', 'There is no such payroll month');
  if (m.status !== 'approved') throw new AppError('month_not_approved', 'Only an approved month is paid');
  const me = principalId(ctx.principal);
  if (m.preparers.includes(me) || m.approvers.includes(me)) throw new AppError('same_person', 'The person who prepared or approved a month can’t pay it');
  if ((await moneyAccountRefusal(ctx, accountId)) !== null) throw new AppError('not_money_account', 'Pay from Cash or a bank account');
  // A payslip of nothing needs no payment: only what is owed is batched, and the month is paid when none of that is left.
  const unpaid = (await tx.select().from(payslips).where(and(eq(payslips.monthId, id), isNull(payslips.batchId))).orderBy(asc(payslips.id)).for('update')).filter((p) => dec(p.net).gt(0));
  const chosen = payslipIds === undefined ? unpaid : unpaid.filter((p) => payslipIds.includes(p.id));
  if (chosen.length === 0 || (payslipIds !== undefined && chosen.length !== new Set(payslipIds).size)) throw new AppError('nothing_to_pay', 'There is nothing to pay in that');
  const min = rule(m.rules, MIN_BATCH);
  // D-20: a total must not show one person's pay (ADR-014 §6): without pay:read, at least `min` in a batch, leaving none or at least `min`.
  const left = unpaid.length - chosen.length;
  if (!ctx.can('pay:read') && (chosen.length < min || (left > 0 && left < min))) {
    throw new AppError('batch_too_small', `Pay at least ${min} payslips at a time, and leave none or at least ${min} unpaid`);
  }
  const total = roundMoney(sum(chosen.map((p) => p.net)));
  if (!dec(total).gt(0)) throw new AppError('nothing_to_pay', 'There is nothing to pay in that');
  const batchId = randomUUID();
  await holdSeries(ctx, [JOURNAL_SERIES]);
  const posted = await postEntry(ctx, { kind: 'payroll_payment', businessDate: today(), source: { table: 'payroll_batches', id: batchId },
    lines: [{ account: { system: 'salaries_payable' }, debit: total }, { account: { id: accountId }, credit: total }] });
  await tx.insert(payrollBatches).values({ id: batchId, monthId: id, accountId, count: chosen.length, total, entryId: posted.id });
  await tx.update(payslips).set({ batchId }).where(inArray(payslips.id, chosen.map((p) => p.id)));
  if (chosen.length === unpaid.length) { await tx.update(payrollMonths).set({ status: 'paid' }).where(eq(payrollMonths.id, id)); await ctx.jobs.send(PAYSLIP_EMAIL, { monthId: id }); } // payslips go out once the month is paid (ADR-014 §9)
  return { id: batchId, count: chosen.length, total };
}

/** POST /payroll/advances: an advance, recovered from later months' pay. */
export async function advance(ctx: Ctx, { employeeId, amount, perMonth, accountId }: In<typeof giveAdvance>): Promise<Out<typeof giveAdvance>> {
  const user = await signInOf(ctx, employeeId);
  if (ctx.principal.kind === 'user' && ctx.principal.userId === user) throw new AppError('own_advance', 'You can’t give yourself an advance');
  if ((await employeeProfile(ctx, { id: employeeId })).exit !== null) throw new AppError('exit_recorded', 'An exit is recorded for this person: no new advance');
  await holdPeriod(ctx, today());
  if ((await moneyAccountRefusal(ctx, accountId)) !== null) throw new AppError('not_money_account', 'Pay from Cash or a bank account');
  const id = randomUUID();
  await holdSeries(ctx, [JOURNAL_SERIES]);
  const posted = await postEntry(ctx, { kind: 'salary_advance', businessDate: today(), source: { table: 'salary_advances', id },
    lines: [{ account: { system: 'staff_advances' }, debit: amount }, { account: { id: accountId }, credit: amount }] });
  await payrollTx(ctx).insert(salaryAdvances).values({ id, employeeId, givenOn: today(), amount, perMonth, entryId: posted.id });
  return { id };
}

const guard = (ctx: Ctx) => {
  if (!['pay:read', 'pay:write', 'payroll:approve', 'payroll:pay'].some((k) => ctx.can(k))) throw new AppError('forbidden', 'You can’t see payroll');
};

/** GET /payroll/months: each month's count and total (not one person's pay). */
export async function months(ctx: Ctx): Promise<Out<typeof listPayrollMonths>> {
  guard(ctx);
  const tx = payrollTx(ctx);
  const sees = ctx.can('pay:read');
  const list = await tx.select().from(payrollMonths).orderBy(asc(payrollMonths.month));
  const slips = await tx.select({ monthId: payslips.monthId, net: payslips.net, batchId: payslips.batchId }).from(payslips);
  const leavers = sees ? await namesOf(ctx, list.flatMap((m) => (m.employeeId === null ? [] : [m.employeeId]))) : new Map<string, { name: string }>();
  return { items: list.map((m) => {
    const mine = slips.filter((s) => s.monthId === m.id); const open = mine.filter((s) => s.batchId === null && dec(s.net).gt(0));
    return { id: m.id, month: m.month, kind: m.kind as 'regular', who: m.employeeId === null ? null : leavers.get(m.employeeId)?.name ?? null, status: m.status as 'open', count: mine.length, unpaidCount: open.length,
      // D-20: a total of fewer than min_batch payslips is one or two people's pay.
      total: sees || mine.length >= rule(m.rules, MIN_BATCH) ? roundMoney(sum(mine.map((s) => s.net))) : null,
      // The unpaid total beside the whole one would show what was paid: so neither side of it may be under the minimum.
      unpaidTotal: sees || ((open.length === 0 || open.length >= rule(m.rules, MIN_BATCH)) && (open.length === mine.length || mine.length - open.length >= rule(m.rules, MIN_BATCH)))
        ? roundMoney(sum(open.map((s) => s.net))) : null };
  }) };
}

/** GET /payroll/months/:id (pay:read). */
export async function monthOf(ctx: Ctx, { id }: In<typeof getPayrollMonth>): Promise<Out<typeof getPayrollMonth>> {
  const tx = payrollTx(ctx);
  const [m] = await tx.select().from(payrollMonths).where(eq(payrollMonths.id, id));
  if (m === undefined) throw new AppError('not_found', 'There is no such payroll month');
  const slips = await tx.select().from(payslips).where(eq(payslips.monthId, id));
  const who = await namesOf(ctx, slips.map((s) => s.employeeId));
  let settlement: Out<typeof getPayrollMonth>['settlement'] = null;
  if (m.employeeId !== null) {
    try {
      const { advanceLeft, overpaidDays } = await work(ctx, m, new Map(slips.map((p) => [p.employeeId, p])), new Map());
      settlement = { advanceLeft, overpaidDays };
    } catch (e) { if (!(e instanceof AppError)) throw e; } // a month that no longer works out says so when it's approved
  }
  return { settlement, id: m.id, month: m.month, kind: m.kind as 'regular', status: m.status as 'open', payslips: slips.map((s) => ({ id: s.id, employeeId: s.employeeId,
    code: who.get(s.employeeId)?.code ?? '', name: who.get(s.employeeId)?.name ?? '', paidDays: days(s.paidHalves), basic: s.basic, hra: s.hra,
    otherAllowances: s.otherAllowances, adjustment: s.adjustment, encashment: s.encashment, adjustmentReason: s.adjustmentReason, tds: s.tds,
    advanceRecovered: s.advanceRecovered, ...statutoryOf(s), net: s.net, paid: s.batchId !== null || dec(s.net).eq(0) }))
    .toSorted((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)) };
}
