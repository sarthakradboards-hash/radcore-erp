'use client';
// PF, ESIC, professional tax and LWF rates (RAD-217, ADR-014 §8): dated rows an admin adds, each unchecked until a person
// confirms it. A new rate is a new row from its date; a month isn't approved on an unchecked row.
import { addEsicRate, addLwfRate, addPfRate, addPtSlab, confirmStatutory, listStatutory } from '@radcore/lib-payroll/contract';
import { formatDate, formatMoney, stateName } from '@radcore/lib-common';
import { useState } from 'react';
import { z } from 'zod';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { asWritten } from '../../admin/decimal.ts';
import { wholeList } from '../../admin/workshop/shared.ts';
import { failure, HR_MESSAGES } from '../shared.ts';

type Row = { id: string; confirmed: boolean } & Record<string, string | boolean | null>;
type Table = 'pf' | 'esic' | 'pt' | 'lwf';
// Each table's columns, in the order shown; the first is always the date it applies from.
const FIELDS: Record<Table, readonly string[]> = {
  pf: ['effectiveFrom', 'employeeRate', 'employerEpfRate', 'employerEpsRate', 'edliRate', 'adminRate', 'wageCeiling'],
  esic: ['effectiveFrom', 'employeeRate', 'employerRate', 'wageLimit'],
  pt: ['state', 'effectiveFrom', 'grossFrom', 'grossTo', 'amount', 'februaryAmount'],
  lwf: ['state', 'effectiveFrom', 'employeeAmount', 'employerAmount', 'months'],
};
const OPTIONAL = new Set(['grossTo', 'februaryAmount']);
// Every other column is a figure: a percentage (…Rate) or an amount of money.
const WORDS = new Set(['effectiveFrom', 'state', 'months']);
const shown = (f: string, v: string | null): string => {
  if (v === null) return '—';
  if (f === 'effectiveFrom') return formatDate(v);
  if (f === 'state') return stateName(v) ?? v;
  if (f === 'months') return v;
  return /Rate$/.test(f) ? asWritten(v) : formatMoney(v);
};
// Checked on the page as on the server: a date, a percentage, an amount, a state code, months like 6,12.
const RULE: Record<string, z.ZodType<string>> = {
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, t('hr.st.err.date')),
  state: z.string().refine((v) => stateName(v) !== undefined, t('hr.st.err.state')),
  months: z.string().regex(/^([1-9]|1[0-2])(,([1-9]|1[0-2]))*$/, t('hr.st.err.months')),
};
const rule = (f: string): z.ZodType<string> => RULE[f] ?? (/Rate$/.test(f)
  ? z.string().regex(/^[0-9]{1,3}(\.[0-9]{1,6})?$/, t('hr.st.err.rate')).refine((v) => Number(v) <= 100, t('hr.st.err.rate'))
  : z.string().regex(/^[0-9]+(\.[0-9]{1,2})?$/, t('hr.st.err.amount')));
const schemaFor = (table: Table) => z.object(Object.fromEntries(FIELDS[table].map((f) => [f, OPTIONAL.has(f) ? rule(f).or(z.literal('')) : rule(f)])));

export default function StatutoryPage() {
  const data = useApiQuery(listStatutory, {});
  const confirm = useApiMutation(confirmStatutory, { invalidates: [listStatutory] });
  const [adding, setAdding] = useState<Table | null>(null);
  const [problem, setProblem] = useState('');
  const add = { pf: useApiMutation(addPfRate, { invalidates: [listStatutory] }), esic: useApiMutation(addEsicRate, { invalidates: [listStatutory] }),
    pt: useApiMutation(addPtSlab, { invalidates: [listStatutory] }), lwf: useApiMutation(addLwfRate, { invalidates: [listStatutory] }) };
  const heading = (f: string) => t((f === 'state' ? 'hr.st.col.state' : `hr.st.f.${f}`) as MessageKey);
  // What a row's Confirm confirms: its table, state, date and salary band, so no two read alike.
  const rowName = (table: Table, r: Row) => [t(`hr.st.${table}` as MessageKey), ...FIELDS[table].filter((f) => ['state', 'effectiveFrom', 'grossFrom'].includes(f))
    .map((f) => `${heading(f)} ${shown(f, r[f] as string | null)}`)].join(', ');
  const section = (table: Table) => {
    const columns: Column<Row>[] = [
      ...FIELDS[table].map((f) => ({ id: f, header: heading(f), numeric: !WORDS.has(f),
        cell: (r: Row) => shown(f, r[f] as string | null) })),
      { id: 'confirmed', header: t('hr.st.f.confirmed'), cell: (r) => (r.confirmed ? t('hr.st.yes') : (
        <button type="button" className="kit-button" aria-disabled={confirm.isPending} aria-label={t('hr.st.confirmFor', { what: rowName(table, r) })} onClick={() => {
          if (confirm.isPending) return;
          setProblem('');
          confirm.submit({ table, id: r.id }).then(() => later(t('hr.st.confirmed')), (e: unknown) => setProblem(failure(e)));
        }}>{t('hr.st.confirm')}</button>)) },
    ];
    return (
      <section key={table} className="hr-rates" aria-label={t(`hr.st.${table}` as MessageKey)}>
        <h2>{t(`hr.st.${table}` as MessageKey)}</h2>
        <DataTable caption={t(`hr.st.${table}` as MessageKey)} columns={columns} rowKey={(r) => r.id} empty={t('hr.st.none')} list={wholeList(data, (d) => d[table] as Row[])} />
        <button type="button" className="kit-button" onClick={() => setAdding(table)}>{t('hr.st.add')}</button>
      </section>
    );
  };
  return (
    <>
      <h1>{t('hr.st.title')}</h1>
      <p>{t('hr.st.intro')}</p>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {(['pf', 'esic', 'pt', 'lwf'] as const).map(section)}
      {adding === null ? null : (
        <FormDialog key={adding} onOpenChange={(o) => { if (!o) setAdding(null); }} title={t('hr.st.addTo', { table: t(`hr.st.${adding}` as MessageKey) })}
          schema={schemaFor(adding)} defaultValues={Object.fromEntries(FIELDS[adding].map((f) => [f, '']))} messages={HR_MESSAGES}
          cancel={t('admin.cancel')} action={t('hr.st.add')}
          onSubmit={async (v) => {
            const input = Object.fromEntries(Object.entries(v).filter(([k, x]) => !(OPTIONAL.has(k) && x === '')));
            await (add[adding].submit as (i: unknown) => Promise<unknown>)(input);
            setAdding(null);
            later(t('hr.st.added'));
          }}>
          {FIELDS[adding].map((f) => <TextField key={f} name={f} label={t(`hr.st.f.${f}` as MessageKey)} autoComplete="off" {...(f === 'effectiveFrom' ? { type: 'date' } : {})}
            {...(OPTIONAL.has(f) ? { hint: t('hr.st.optional') } : {})} />)}
        </FormDialog>
      )}
    </>
  );
}
