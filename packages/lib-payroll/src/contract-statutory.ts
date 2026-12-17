// lib-payroll's statutory tables (ADR-014 §8, RAD-217): PF, ESIC, professional tax and LWF as dated rows. An admin
// (`payroll:setup`) adds a row from a date and confirms it; a month isn't approved on an unconfirmed row. Rates are not
// personal data. Like every contract file it imports only zod and lib-common (D5).
import { dateString, defineContract, idString, moneyString, stateCodeString } from '@radcore/lib-common';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;
const rate = () => z.string().regex(/^[0-9]{1,3}(\.[0-9]{1,6})?$/, 'Enter a percentage like 12 or 3.67').refine((s) => Number(s) <= 100, 'At most 100');
const base = { id: idString(), effectiveFrom: dateString(), confirmed: z.boolean() };

const pf = z.object({ ...base, employeeRate: z.string(), employerEpfRate: z.string(), employerEpsRate: z.string(), edliRate: z.string(),
  adminRate: z.string(), wageCeiling: moneyString() });
const esic = z.object({ ...base, employeeRate: z.string(), employerRate: z.string(), wageLimit: moneyString() });
const pt = z.object({ ...base, state: z.string(), grossFrom: moneyString(), grossTo: moneyString().nullable(), amount: moneyString(), februaryAmount: moneyString().nullable() });
const lwf = z.object({ ...base, state: z.string(), employeeAmount: moneyString(), employerAmount: moneyString(), months: z.string() });

export const listStatutory = defineContract({
  method: 'GET', path: '/payroll/statutory', auth: 'session', perm: 'payroll:setup', tx: read, input: z.object({}),
  output: z.object({ pf: z.array(pf), esic: z.array(esic), pt: z.array(pt), lwf: z.array(lwf) }),
});

const added = { output: z.object({ id: idString() }), errors: ['rate_exists'] } as const;
const from = { effectiveFrom: dateString() };
export const addPfRate = defineContract({
  method: 'POST', path: '/payroll/statutory/pf', auth: 'session', perm: 'payroll:setup', tx: write, ...added,
  input: z.object({ ...from, employeeRate: rate(), employerEpfRate: rate(), employerEpsRate: rate(), edliRate: rate(), adminRate: rate(), wageCeiling: moneyString() }),
});
export const addEsicRate = defineContract({
  method: 'POST', path: '/payroll/statutory/esic', auth: 'session', perm: 'payroll:setup', tx: write, ...added,
  input: z.object({ ...from, employeeRate: rate(), employerRate: rate(), wageLimit: moneyString() }),
});
export const addPtSlab = defineContract({
  method: 'POST', path: '/payroll/statutory/pt', auth: 'session', perm: 'payroll:setup', tx: write, ...added,
  input: z.object({ ...from, state: stateCodeString(), grossFrom: moneyString(), grossTo: moneyString().optional(), amount: moneyString(), februaryAmount: moneyString().optional() }),
});
export const addLwfRate = defineContract({
  method: 'POST', path: '/payroll/statutory/lwf', auth: 'session', perm: 'payroll:setup', tx: write, ...added,
  input: z.object({ ...from, state: stateCodeString(), employeeAmount: moneyString(), employerAmount: moneyString(),
    months: z.string().regex(/^([1-9]|1[0-2])(,([1-9]|1[0-2]))*$/, 'Months like 6,12') }),
});
/** Says the labour adviser has checked a row. */
export const confirmStatutory = defineContract({
  method: 'POST', path: '/payroll/statutory/:table/:id/confirm', auth: 'session', perm: 'payroll:setup', tx: write,
  input: z.object({ table: z.enum(['pf', 'esic', 'pt', 'lwf']), id: idString() }), output: z.object({}),
});
