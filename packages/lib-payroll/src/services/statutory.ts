// PF, ESIC, professional tax and LWF (ADR-014 §8, RAD-217): the rows in force on a month's last day, and each payslip's
// figures from them. All Decimal. The rounding is each due's own rule: PF to the nearest rupee, half up (EPFO's
// contribution rounding, each of the employee's, EPS and EPF shares, the EPF share being the employer's whole 12% rounded
// less EPS rounded), ESIC up to the next rupee (the ESIC Act's rule for both shares), PT and LWF are whole rupee amounts.
import { esicRates, lwfRates, payrollTx, pfRates, ptSlabs, statutoryPayments } from '@radcore/db/payroll';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { dec, Decimal, roundMoney, stateName } from '@radcore/lib-common';
import { and, eq, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import type { addEsicRate, addLwfRate, addPfRate, addPtSlab, confirmStatutory, listStatutory } from '../contract-statutory.ts';

type In<C extends { input: z.ZodType }> = z.output<C['input']>;
type Out<C extends { output: z.ZodType }> = z.input<C['output']>;
type Row<T> = Omit<T, 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy'>;
export type Rates = { pf: Row<typeof pfRates.$inferSelect>[]; esic: Row<typeof esicRates.$inferSelect>[];
  pt: Row<typeof ptSlabs.$inferSelect>[]; lwf: Row<typeof lwfRates.$inferSelect>[] };

/** Every statutory row (a few dozen), read once for a run. */
export async function loadRates(ctx: Ctx): Promise<Rates> {
  const tx = payrollTx(ctx);
  return { pf: await tx.select().from(pfRates), esic: await tx.select().from(esicRates), pt: await tx.select().from(ptSlabs), lwf: await tx.select().from(lwfRates) };
}

/** The rows that share the latest `effectiveFrom` on or before `end`: a rate change applies from its date. */
const inForce = <T extends { effectiveFrom: string }>(rows: readonly T[], end: string): T[] => {
  const ok = rows.filter((r) => r.effectiveFrom <= end);
  const top = ok.reduce((m, r) => (r.effectiveFrom > m ? r.effectiveFrom : m), '');
  return ok.filter((r) => r.effectiveFrom === top);
};
const pct = (wage: ReturnType<typeof dec>, rate: string) => wage.times(rate).div(100);
const rupee = (d: ReturnType<typeof dec>) => roundMoney(d.toDecimalPlaces(0, Decimal.ROUND_HALF_UP));
const upRupee = (d: ReturnType<typeof dec>) => roundMoney(d.ceil());
const ZERO = '0.00';

export const NO_STATUTORY = { pfEmployee: ZERO, esicEmployee: ZERO, pt: ZERO, lwfEmployee: ZERO, pfEpf: ZERO, pfEps: ZERO, pfEdli: ZERO, pfAdmin: ZERO,
  esicEmployer: ZERO, lwfEmployer: ZERO };
export type Statutory = typeof NO_STATUTORY;

/** The start of the ESIC contribution period (April or October) a month falls in. */
const periodStart = (month: string): string => {
  const y = Number(month.slice(0, 4)); const m = Number(month.slice(5));
  return m >= 10 ? `${y}-10-01` : m >= 4 ? `${y}-04-01` : `${y - 1}-10-01`;
};

type Person = { month: string; end: string; state: string | null; joinedOn: string | null; basic: string; hra: string; otherAllowances: string; adjustment?: string;
  epsMember?: boolean; ptExempt?: boolean;
  salary: readonly { fromDate: string; basic: string; hra: string; otherAllowances: string; pfOnFullBasic: boolean }[] };

/** One person's statutory figures for a month, and what stops them being relied on (a missing or unconfirmed row). */
export function statutoryFor(rates: Rates, p: Person): { figures: Statutory; unchecked: string[] } {
  const f = { ...NO_STATUTORY };
  const unchecked: string[] = [];
  const gross = dec(p.basic).plus(p.hra).plus(p.otherAllowances);
  const check = (what: string, rows: readonly { confirmed: boolean }[]) => { if (rows.length === 0 || rows.some((r) => !r.confirmed)) unchecked.push(what); };
  // PF: the basic earned, capped at the ceiling unless the salary row says full basic.
  const [pf] = inForce(rates.pf, p.end);
  check('PF rates', pf === undefined ? [] : [pf]);
  if (pf !== undefined && dec(p.basic).gt(0)) {
    const full = p.salary.findLast((s) => s.fromDate <= p.end)?.pfOnFullBasic === true;
    const wage = full || dec(p.basic).lte(pf.wageCeiling) ? dec(p.basic) : dec(pf.wageCeiling);
    // On the full basic, EPS and EDLI stay on the ceiling; the employee's rate, the employer's whole share and the admin charge go on the whole wage.
    const capped = wage.gt(pf.wageCeiling) ? dec(pf.wageCeiling) : wage;
    // Someone outside EPS (joined late on high wages, or 58 or over) has the employer's whole share in EPF.
    const eps = p.epsMember === false ? dec('0') : rupee(pct(capped, pf.employerEpsRate));
    f.pfEmployee = rupee(pct(wage, pf.employeeRate)); f.pfEps = roundMoney(eps);
    f.pfEpf = roundMoney(dec(rupee(pct(wage, dec(pf.employerEpfRate).plus(pf.employerEpsRate).toString()))).minus(eps));
    f.pfEdli = rupee(pct(capped, pf.edliRate)); f.pfAdmin = rupee(pct(wage, pf.adminRate));
  }
  // ESIC: covered for a whole contribution period if the salary on its first day (or the day they joined) is within the limit.
  const [esic] = inForce(rates.esic, p.end);
  check('ESIC rates', esic === undefined ? [] : [esic]);
  if (esic !== undefined && gross.gt(0)) {
    const start = periodStart(p.month);
    const ref = p.joinedOn !== null && p.joinedOn > start ? p.joinedOn : start;
    const then = p.salary.findLast((s) => s.fromDate <= ref) ?? p.salary[0];
    if (then !== undefined && dec(then.basic).plus(then.hra).plus(then.otherAllowances).lte(esic.wageLimit)) {
      // Arrears and other adjustments are ESIC wages too.
      const wages = gross.plus(p.adjustment ?? '0');
      if (wages.gt(0)) { f.esicEmployee = upRupee(pct(wages, esic.employeeRate)); f.esicEmployer = upRupee(pct(wages, esic.employerRate)); }
    }
  }
  // PT and LWF follow the work state. A state with no rows is unchecked, never silently nothing: a state that levies neither
  // needs a confirmed row of 0 (a PT slab of 0 and up for 0, an LWF row of 0 and 0), so a person has checked it.
  if (p.state === null) unchecked.push('work state');
  else {
    const slabs = inForce(rates.pt.filter((s) => s.state === p.state), p.end);
    check(`professional tax of ${stateName(p.state) ?? p.state}`, slabs);
    // Dues are on wages paid: someone who earned nothing this month has none.
    const slab = slabs.find((s) => gross.gte(s.grossFrom) && (s.grossTo === null || gross.lte(s.grossTo)));
    if (slab !== undefined && gross.gt(0) && p.ptExempt !== true) f.pt = roundMoney(p.month.endsWith('-02') && slab.februaryAmount !== null ? slab.februaryAmount : slab.amount);
    const lwf = inForce(rates.lwf.filter((s) => s.state === p.state), p.end);
    check(`LWF of ${stateName(p.state) ?? p.state}`, lwf);
    const due = lwf.find((s) => s.months.split(',').includes(String(Number(p.month.slice(5)))));
    if (due !== undefined && gross.gt(0)) { f.lwfEmployee = roundMoney(due.employeeAmount); f.lwfEmployer = roundMoney(due.employerAmount); }
  }
  return { figures: f, unchecked };
}

/** GET /payroll/statutory (payroll:setup). */
export async function statutory(ctx: Ctx): Promise<Out<typeof listStatutory>> {
  const r = await loadRates(ctx);
  const by = <T extends { effectiveFrom: string }>(rows: T[]) => rows.toSorted((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : a.effectiveFrom > b.effectiveFrom ? -1 : 0));
  return { pf: by(r.pf), esic: by(r.esic), pt: by(r.pt).toSorted((a, b) => (a.state < b.state ? -1 : a.state > b.state ? 1 : 0)),
    lwf: by(r.lwf).toSorted((a, b) => (a.state < b.state ? -1 : a.state > b.state ? 1 : 0)) } as Out<typeof listStatutory>;
}

const exists = (): never => { throw new AppError('rate_exists', 'There is already a row for that date'); };

/** POST /payroll/statutory/pf. */
export async function addPf(ctx: Ctx, i: In<typeof addPfRate>): Promise<Out<typeof addPfRate>> {
  const tx = payrollTx(ctx);
  const [r] = await tx.insert(pfRates).values(i).onConflictDoNothing().returning({ id: pfRates.id });
  return { id: r?.id ?? exists() };
}
/** POST /payroll/statutory/esic. */
export async function addEsic(ctx: Ctx, i: In<typeof addEsicRate>): Promise<Out<typeof addEsicRate>> {
  const tx = payrollTx(ctx);
  const [r] = await tx.insert(esicRates).values(i).onConflictDoNothing().returning({ id: esicRates.id });
  return { id: r?.id ?? exists() };
}
/** POST /payroll/statutory/pt: one slab of a state's table from a date. */
export async function addPt(ctx: Ctx, i: In<typeof addPtSlab>): Promise<Out<typeof addPtSlab>> {
  const tx = payrollTx(ctx);
  const [r] = await tx.insert(ptSlabs).values({ ...i, grossTo: i.grossTo ?? null, februaryAmount: i.februaryAmount ?? null }).onConflictDoNothing().returning({ id: ptSlabs.id });
  return { id: r?.id ?? exists() };
}
/** POST /payroll/statutory/lwf. */
export async function addLwf(ctx: Ctx, i: In<typeof addLwfRate>): Promise<Out<typeof addLwfRate>> {
  const tx = payrollTx(ctx);
  const [r] = await tx.insert(lwfRates).values(i).onConflictDoNothing().returning({ id: lwfRates.id });
  return { id: r?.id ?? exists() };
}
/** POST /payroll/statutory/:table/:id/confirm. */
export async function confirm(ctx: Ctx, { table, id }: In<typeof confirmStatutory>): Promise<Out<typeof confirmStatutory>> {
  const tx = payrollTx(ctx);
  const t = { pf: pfRates, esic: esicRates, pt: ptSlabs, lwf: lwfRates }[table];
  const done = await tx.update(t).set({ confirmed: true }).where(eq(t.id, id)).returning({ id: t.id });
  if (done.length === 0) throw new AppError('not_found', 'There is no such row');
  return {};
}

/** A month with a live payment over (RAD-237) doesn't reopen: the figure the payment is for would go with it. */
export async function refuseIfPaidOver(ctx: Ctx, month: string): Promise<void> {
  const [over] = await payrollTx(ctx).select({ id: statutoryPayments.id }).from(statutoryPayments)
    .where(and(eq(statutoryPayments.month, month), isNull(statutoryPayments.cancelledAt))).limit(1);
  if (over !== undefined) throw new AppError('statutory_paid', 'PF, ESIC, PT, LWF or TDS is already paid over for this month: cancel those payments first');
}
