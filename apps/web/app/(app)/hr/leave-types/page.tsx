'use client';
// Leave types (RAD-215, hr:setup; D-14): each kind of leave, its year's quota, how it accrues, what carries over and
// whether it's paid. A type is switched off, never deleted.
import { addLeaveType, listLeaveTypes, updateLeaveType } from '@radcore/lib-hr/contract';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { CheckboxField, SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';
import { HR_MESSAGES } from '../shared.ts';

type Kind = z.output<typeof listLeaveTypes.output>['items'][number];
const whole = (label: string) => z.string().trim().regex(/^[0-9]{1,3}$/, label).transform(Number).pipe(z.number().max(366));
const schema = z.object({ name: addLeaveType.input.shape.name, paid: z.boolean(), daysAYear: whole(t('hr.lt.err.days')), accrual: addLeaveType.input.shape.accrual,
  carryCap: whole(t('hr.lt.err.days')), encashed: z.boolean(), active: z.boolean() });
const blank = { name: '', paid: true, daysAYear: '0', accrual: 'monthly', carryCap: '0', encashed: false, active: true } as const;

export default function LeaveTypesPage() {
  const q = useApiQuery(listLeaveTypes, {});
  const mayEdit = useMe().permissions.includes('hr:setup');
  const add = useApiMutation(addLeaveType, { invalidates: [listLeaveTypes] });
  const edit = useApiMutation(updateLeaveType, { invalidates: [listLeaveTypes] });
  const [acting, setActing] = useState<Kind | 'new' | null>(null);
  const kind = acting === 'new' || acting === null ? undefined : acting;
  const columns: Column<Kind>[] = [
    { id: 'name', header: t('hr.lt.name'), cell: (k) => k.name },
    { id: 'paid', header: t('hr.lt.paid'), cell: (k) => t(k.paid ? 'hr.lt.yes' : 'hr.lt.no') },
    { id: 'days', header: t('hr.lt.days'), cell: (k) => k.daysAYear },
    { id: 'accrual', header: t('hr.lt.accrual'), cell: (k) => t(`hr.lt.accrual.${k.accrual}` as MessageKey) },
    { id: 'carry', header: t('hr.lt.carry'), cell: (k) => k.carryCap },
    { id: 'encashed', header: t('hr.lt.encashed'), cell: (k) => t(k.encashed ? 'hr.lt.yes' : 'hr.lt.no') },
    { id: 'active', header: t('hr.lt.active'), cell: (k) => t(k.active ? 'hr.lt.yes' : 'hr.lt.no') },
    ...(mayEdit ? [{ id: 'act', header: '', cell: (k: Kind) => (
      <button type="button" className="kit-button" aria-label={t('hr.lt.editFor', { name: k.name })} onClick={() => setActing(k)}>{t('hr.lt.edit')}</button>
    ) }] : []),
  ];
  return (
    <>
      <h1>{t('hr.lt.title')}</h1>
      <p>{t('hr.lt.intro')}</p>
      {mayEdit ? <button type="button" className="kit-button" onClick={() => setActing('new')}>{t('hr.lt.add')}</button> : null}
      <DataTable caption={t('hr.lt.title')} columns={columns} rowKey={(k) => k.id} empty={t('hr.lt.empty')} list={wholeList(q, (d) => d.items)} />
      <FormDialog key={kind?.id ?? (acting === null ? '' : 'new')} open={acting !== null} onOpenChange={(o) => { if (!o) setActing(null); }} title={t(kind === undefined ? 'hr.lt.add' : 'hr.lt.edit')}
        schema={schema} defaultValues={kind === undefined ? blank : { ...kind, daysAYear: String(kind.daysAYear), carryCap: String(kind.carryCap) }}
        messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.lt.save')} onSubmit={async (v) => {
          if (kind === undefined) await add.submit(v);
          else await edit.submit({ id: kind.id, ...v });
          setActing(null);
          later(t('hr.lt.saved'));
        }}>
        <TextField name="name" label={t('hr.lt.name')} autoComplete="off" />
        <CheckboxField name="paid" label={t('hr.lt.paid')} />
        <TextField name="daysAYear" label={t('hr.lt.days')} inputMode="numeric" autoComplete="off" />
        <SelectField name="accrual" label={t('hr.lt.accrual')} options={[{ value: 'monthly', label: t('hr.lt.accrual.monthly') }, { value: 'yearly', label: t('hr.lt.accrual.yearly') }]} />
        <TextField name="carryCap" label={t('hr.lt.carry')} inputMode="numeric" autoComplete="off" />
        <CheckboxField name="encashed" label={t('hr.lt.encashed')} />
        <CheckboxField name="active" label={t('hr.lt.active')} />
      </FormDialog>
    </>
  );
}
