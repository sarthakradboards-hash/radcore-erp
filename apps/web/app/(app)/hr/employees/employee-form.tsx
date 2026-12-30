'use client';
// Adding an employee and correcting one's details (RAD-271, employees:write): one form. A correction sends only what
// changed; a masked phone shows as an empty box, so the mask is never saved over the number (ADR-001 §7a).
import { isMasked } from '@radcore/lib-common';
import { addEmployee, getEmployee, listEmployees, updateEmployee } from '@radcore/lib-hr/contract';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { enterLeavesDate, wholeDate } from '../../../../components/ui/form/whole-date.ts';
import { useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { HR_MESSAGES, optional } from '../shared.ts';

type Employee = z.output<typeof getEmployee.output>;
const f = addEmployee.input.shape;
const schema = z.object({ code: f.code, name: f.name, phone: optional(z.string()).pipe(f.phone), email: optional(z.string()).pipe(f.email),
  designation: optional(z.string()).pipe(f.designation), joinedOn: optional(z.string()).pipe(f.joinedOn) })
  .transform((v, ctx) => { wholeDate(ctx, 'joinedOn', t('hr.employees.joinedPartial')); return v; });

/** Mounted only while open, so it starts from the employee as they are now. With no `employee` it adds one. */
export function EmployeeForm({ employee, onClose }: { employee?: Employee; onClose: () => void }) {
  // As it was on opening: a refetch on window focus must not change what the boxes are compared with.
  const [e] = useState(employee);
  const add = useApiMutation(addEmployee, { invalidates: [listEmployees] });
  const update = useApiMutation(updateEmployee, { invalidates: [getEmployee, listEmployees] });
  const router = useRouter();
  const phone = e === undefined || e.phone === null || isMasked(e.phone) ? null : e.phone;
  const title = t(e === undefined ? 'hr.employees.add' : 'hr.employees.editTitle');
  return (
    <FormDialog onOpenChange={onClose} title={title} schema={schema} messages={HR_MESSAGES} cancel={t('admin.cancel')}
      action={e === undefined ? title : t('hr.employees.save')}
      defaultValues={{ code: e?.code ?? '', name: e?.name ?? '', phone: phone ?? '', email: '', designation: e?.designation ?? '', joinedOn: e?.joinedOn ?? '' }}
      onSubmit={async (v) => {
        if (e === undefined) {
          const { id } = await add.submit(v);
          router.push(`/hr/employees/${id}`);
          return;
        }
        const was = { code: e.code, name: e.name, phone, designation: e.designation, joinedOn: e.joinedOn };
        const changed = Object.fromEntries((Object.keys(was) as (keyof typeof was)[]).filter((k) => (v[k] ?? null) !== was[k]).map((k) => [k, v[k] ?? null]));
        if (Object.keys(changed).length > 0) await update.submit({ id: e.id, ...changed });
        onClose();
      }}>
      <TextField name="code" label={t('hr.hiring.code')} autoComplete="off" />
      <TextField name="name" label={t('hr.col.name')} autoComplete="off" />
      <TextField name="phone" label={t('hr.col.phone')} type="tel" autoComplete="off" {...(e !== undefined && isMasked(e.phone) ? { hint: t('hr.stat.blank') } : {})} />
      {e === undefined ? <TextField name="email" label={t('hr.col.email')} type="email" autoComplete="off" /> : null}
      <TextField name="designation" label={t('hr.col.designation')} autoComplete="off" />
      <TextField name="joinedOn" label={t('hr.hiring.joinedOn')} type="date" onKeyDown={enterLeavesDate} />
    </FormDialog>
  );
}
