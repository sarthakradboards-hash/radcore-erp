'use client';
// An employee's work state and PF, ESIC and PAN numbers (RAD-217, employees:write). They are personal data (pii()): a mask is never
// saved, so a blank field leaves its value as it was. Payroll needs a work state for professional tax and LWF.
import { GST_STATES, isMasked, panString } from '@radcore/lib-common';
import { getEmployee, updateEmployee } from '@radcore/lib-hr/contract';
import { z } from 'zod';
import { CheckboxField, SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { HR_MESSAGES } from '../../shared.ts';

type Employee = z.output<typeof getEmployee.output>;
const blank = z.literal('');
const schema = z.object({
  workState: z.string(),
  pan: panString().or(blank),
  uan: z.string().regex(/^[0-9]{12}$/, t('hr.stat.err.uan')).or(blank),
  esicNumber: z.string().regex(/^[0-9]{10,17}$/, t('hr.stat.err.esic')).or(blank),
  epsMember: z.boolean(),
  ptExempt: z.boolean(),
  clearWorkState: z.boolean(), clearPan: z.boolean(), clearUan: z.boolean(), clearEsicNumber: z.boolean(),
});
const STATES = Object.entries(GST_STATES).sort(([, a], [, b]) => a.localeCompare(b)).map(([value, label]) => ({ value, label }));
const shown = (v: string | null | { masked: string }) => (v === null || isMasked(v) ? '' : v);

export function StatutoryDetails({ e }: { e: Employee }) {
  const save = useApiMutation(updateEmployee, { invalidates: [getEmployee] });
  return (
    <section aria-labelledby="stat-title">
      <h2 id="stat-title">{t('hr.stat.title')}</h2>
      <p>{t('hr.stat.intro')}</p>
      <Form key={`${e.workState ?? ''}${shown(e.pan)}${shown(e.uan)}${shown(e.esicNumber)}${e.epsMember}${e.ptExempt}`} schema={schema} saved={false} messages={HR_MESSAGES}
        defaultValues={{ workState: e.workState ?? '', pan: shown(e.pan), uan: shown(e.uan), esicNumber: shown(e.esicNumber), epsMember: e.epsMember, ptExempt: e.ptExempt,
          clearWorkState: false, clearPan: false, clearUan: false, clearEsicNumber: false }}
        onSubmit={async (v) => {
          // Only what was typed: a blank is "leave it"; a ticked Remove sets it to nothing (null).
          const field = <K extends 'workState' | 'pan' | 'uan' | 'esicNumber'>(k: K) => (v[`clear${k[0]?.toUpperCase() ?? ''}${k.slice(1)}` as 'clearPan'] ? { [k]: null } : v[k] === '' ? {} : { [k]: v[k] });
          await save.submit({ id: e.id, ...field('workState'), ...field('pan'), ...field('uan'), ...field('esicNumber'), epsMember: v.epsMember, ptExempt: v.ptExempt });
          later(t('hr.stat.saved'));
        }}>
        <SelectField name="workState" label={t('hr.profile.state')} placeholder={t('hr.stat.choose')} options={STATES} />
        <CheckboxField name="clearWorkState" label={t('hr.stat.clear', { what: t('hr.profile.state') })} />
        <TextField name="pan" label={t('hr.profile.pan')} autoComplete="off" hint={t('hr.stat.blank')} />
        <CheckboxField name="clearPan" label={t('hr.stat.clear', { what: t('hr.profile.pan') })} />
        <TextField name="uan" label={t('hr.profile.uan')} inputMode="numeric" autoComplete="off" hint={t('hr.stat.blank')} />
        <CheckboxField name="clearUan" label={t('hr.stat.clear', { what: t('hr.profile.uan') })} />
        <TextField name="esicNumber" label={t('hr.profile.esic')} inputMode="numeric" autoComplete="off" hint={t('hr.stat.blank')} />
        <CheckboxField name="clearEsicNumber" label={t('hr.stat.clear', { what: t('hr.profile.esic') })} />
        <CheckboxField name="epsMember" label={t('hr.stat.eps')} hint={t('hr.stat.epsHint')} />
        <CheckboxField name="ptExempt" label={t('hr.stat.ptExempt')} hint={t('hr.stat.ptExemptHint')} />
        <SubmitButton>{t('hr.stat.save')}</SubmitButton>
      </Form>
    </section>
  );
}
