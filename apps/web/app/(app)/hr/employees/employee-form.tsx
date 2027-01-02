'use client';
// Adding an employee and correcting one's details (RAD-271, employees:write): one form. A correction sends only what
// changed; a masked value shows as an empty box, so the mask is never saved over it (ADR-001 §7a). A correction also
// holds the email (RAD-238: payroll emails the payslip link there) and the work state and PF, ESIC and PAN numbers
// (RAD-217). A blank leaves what is saved; a ticked Remove clears it.
import { GST_STATES, isMasked, panString } from '@radcore/lib-common';
import { addEmployee, getEmployee, listEmployees, suggestEmployeeCode, updateEmployee } from '@radcore/lib-hr/contract';
import { useRouter } from '../../../../components/ui/page-router.ts';
import { useEffect, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { CheckboxField, SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { HR_MESSAGES, optional } from '../shared.ts';

type Employee = z.output<typeof getEmployee.output>;
const f = addEmployee.input.shape;
const blank = z.literal('');
const schema = z.object({ code: f.code, name: f.name, phone: optional(z.string()).pipe(f.phone), email: optional(z.string()).pipe(f.email),
  designation: optional(z.string()).pipe(f.designation), joinedOn: optional(z.string()).pipe(f.joinedOn),
  workState: z.string(),
  pan: panString().or(blank),
  uan: z.string().regex(/^[0-9]{12}$/, t('hr.stat.err.uan')).or(blank),
  esicNumber: z.string().regex(/^[0-9]{10,17}$/, t('hr.stat.err.esic')).or(blank),
  epsMember: z.boolean(), ptExempt: z.boolean(),
  clearPhone: z.boolean(), clearEmail: z.boolean(), clearWorkState: z.boolean(), clearPan: z.boolean(), clearUan: z.boolean(), clearEsicNumber: z.boolean() });
// Daman and Diu before 2020, Andhra Pradesh before 2014 and Centre Jurisdiction: nobody works there now.
const NOT_WORKED_IN = ['25', '28', '99'];
const STATES = Object.entries(GST_STATES).sort(([, a], [, b]) => a.localeCompare(b)).map(([value, label]) => ({ value, label }));
const shown = (v: string | null | { masked: string }) => (v === null || isMasked(v) ? null : v);
const PERSONAL = [['phone', 'clearPhone'], ['email', 'clearEmail'], ['workState', 'clearWorkState'], ['pan', 'clearPan'], ['uan', 'clearUan'], ['esicNumber', 'clearEsicNumber']] as const;

/** Offers the next free code in the empty box, until the person changes the box: a late answer never goes over what was
 * typed, and the offer alone is not an unsaved change. After the code was taken meanwhile, the next one is beside the box. */
function SuggestedCode({ taken }: { taken: number }) {
  const q = useApiQuery(suggestEmployeeCode, {}, { staleTime: 0 });
  // This opening's answer only: not an earlier one kept in the cache, nor one left over from before a failed read.
  const code = q.isSuccess && q.isFetchedAfterMount ? q.data.code : null;
  const { getValues, resetField, setFocus, setValue } = useFormContext<{ code: string }>();
  const value = useWatch<{ code: string }>({ name: 'code' });
  const offered = useRef('');
  const touched = useRef(false);
  useEffect(() => { if (value !== undefined && value !== offered.current) touched.current = true; }, [value]);
  useEffect(() => {
    if (code === null || touched.current || getValues('code') !== '') return undefined;
    offered.current = code;
    resetField('code', { defaultValue: code });
    // The cursor is in the box on opening: selected, so that typing replaces the offer.
    const box = document.activeElement;
    if (!(box instanceof HTMLInputElement) || box.name !== 'code') return undefined;
    const frame = requestAnimationFrame(() => box.select());
    return () => cancelAnimationFrame(frame);
  }, [code, getValues, resetField]);
  const { refetch } = q;
  useEffect(() => { if (taken > 0) void refetch(); }, [taken, refetch]);
  if (taken === 0 || code === null || q.isFetching || value === code) return null;
  return (
    <button type="button" className="kit-button" onClick={() => { setValue('code', code, { shouldDirty: true, shouldValidate: true }); setFocus('code'); }}>
      {t('hr.employees.useCode', { code })}
    </button>
  );
}

/** Mounted only while open, so it starts from the employee as they are now. With no `employee` it adds one. */
export function EmployeeForm({ employee, onClose }: { employee?: Employee; onClose: () => void }) {
  // As it was on opening: a refetch on window focus must not change what the boxes are compared with.
  const [e] = useState(employee);
  const add = useApiMutation(addEmployee, { invalidates: [listEmployees] });
  const update = useApiMutation(updateEmployee, { invalidates: [getEmployee, listEmployees] });
  const router = useRouter();
  const [taken, setTaken] = useState(0);
  const kept = (v: unknown) => (v === null ? {} : { hint: t('hr.stat.blank') });
  const remove = (name: string, what: string, v: unknown) => (v === null ? null : <CheckboxField name={name} label={t('hr.stat.clear', { what })} />);
  const title = t(e === undefined ? 'hr.employees.add' : 'hr.employees.editTitle');
  // Remove ticked over something newly typed would drop it without a word, so the two are refused together.
  const checked = schema.superRefine((v, ctx) => {
    for (const [k, clear] of PERSONAL) {
      if (e !== undefined && v[clear] && v[k] && v[k] !== shown(e[k])) ctx.addIssue({ code: 'custom', path: [k], message: t('hr.stat.both') });
    }
  });
  return (
    <FormDialog onOpenChange={onClose} title={title} schema={checked} messages={HR_MESSAGES} cancel={t('admin.cancel')}
      action={e === undefined ? title : t('hr.employees.save')}
      defaultValues={{ code: e?.code ?? '', name: e?.name ?? '', phone: shown(e?.phone ?? null) ?? '', email: shown(e?.email ?? null) ?? '', designation: e?.designation ?? '', joinedOn: e?.joinedOn ?? '',
        workState: e?.workState ?? '', pan: shown(e?.pan ?? null) ?? '', uan: shown(e?.uan ?? null) ?? '', esicNumber: shown(e?.esicNumber ?? null) ?? '',
        epsMember: e?.epsMember ?? false, ptExempt: e?.ptExempt ?? false,
        clearPhone: false, clearEmail: false, clearWorkState: false, clearPan: false, clearUan: false, clearEsicNumber: false }}
      onSubmit={async (v) => {
        if (e === undefined) {
          const { code, name, phone, email, designation, joinedOn } = v;
          const { id } = await add.submit({ code, name, phone, email, designation, joinedOn }).catch((x: unknown) => {
            if (x instanceof ApiError && x.code === 'code_taken') setTaken((n) => n + 1);
            throw x;
          });
          router.push(`/hr/employees/${id}`);
          return;
        }
        const was = { code: e.code, name: e.name, designation: e.designation, joinedOn: e.joinedOn };
        const changed: Record<string, string | boolean | null> = Object.fromEntries((Object.keys(was) as (keyof typeof was)[])
          .filter((k) => (v[k] ?? null) !== was[k]).map((k) => [k, v[k] ?? null]));
        for (const [k, clear] of PERSONAL) {
          if (v[clear]) changed[k] = null;
          else if (v[k] && v[k] !== shown(e[k])) changed[k] = v[k];
        }
        for (const k of ['epsMember', 'ptExempt'] as const) if (v[k] !== e[k]) changed[k] = v[k];
        if (Object.keys(changed).length > 0) {
          await update.submit({ id: e.id, ...changed });
          later(t('hr.stat.saved'));
        }
        onClose();
      }}>
      <TextField name="code" label={t('hr.hiring.code')} autoComplete="off" />
      {e === undefined ? <SuggestedCode taken={taken} /> : null}
      <TextField name="name" label={t('hr.col.name')} autoComplete="off" />
      <TextField name="phone" label={t('hr.col.phone')} type="tel" autoComplete="off" {...(e === undefined ? {} : kept(e.phone))} />
      {e === undefined ? null : remove('clearPhone', t('hr.col.phone'), e.phone)}
      {e !== undefined ? <p>{t('hr.email.intro')}</p> : null}
      <TextField name="email" label={t('hr.col.email')} type="email" autoComplete="off" {...(e === undefined ? {} : kept(e.email))} />
      {e === undefined ? null : remove('clearEmail', t('hr.col.email'), e.email)}
      <TextField name="designation" label={t('hr.col.designation')} autoComplete="off" />
      <TextField name="joinedOn" label={t('hr.hiring.joinedOn')} type="date" />
      {e === undefined ? null : (
        <>
          <p>{t('hr.stat.intro')}</p>
          <SelectField name="workState" label={t('hr.profile.state')} placeholder={t('hr.stat.choose')} options={STATES.filter((s) => s.value === e.workState || !NOT_WORKED_IN.includes(s.value))} />
          {remove('clearWorkState', t('hr.profile.state'), e.workState)}
          <TextField name="pan" label={t('hr.profile.pan')} autoComplete="off" {...kept(e.pan)} />
          {remove('clearPan', t('hr.profile.pan'), e.pan)}
          <TextField name="uan" label={t('hr.profile.uan')} inputMode="numeric" autoComplete="off" {...kept(e.uan)} />
          {remove('clearUan', t('hr.profile.uan'), e.uan)}
          <TextField name="esicNumber" label={t('hr.profile.esic')} inputMode="numeric" autoComplete="off" {...kept(e.esicNumber)} />
          {remove('clearEsicNumber', t('hr.profile.esic'), e.esicNumber)}
          <CheckboxField name="epsMember" label={t('hr.stat.eps')} hint={t('hr.stat.epsHint')} />
          <CheckboxField name="ptExempt" label={t('hr.stat.ptExempt')} hint={t('hr.stat.ptExemptHint')} />
        </>
      )}
    </FormDialog>
  );
}
