'use client';
// The employees (RAD-212 on RAD-92's list, employees:read): by code, a page at a time; phone masked without pii:read.
// Searched and filtered by the server (RAD-271): Active or Left is in the address, so the menu link, Back and a reload agree
// with the list; the search text stays out (ADR-001). employees:write adds one here, without Hiring, then opens their page.
import { addEmployee, listEmployees } from '@radcore/lib-hr/contract';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { SearchBox } from '../../../../components/ui/form/search-box.tsx';
import { Pii } from '../../../../components/ui/masked.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../admin/shared.tsx';
import { chooseInUrl, useShowFromUrl } from '../../show-from-url.ts';
import { HR_MESSAGES, optional } from '../shared.ts';

type Employee = z.output<typeof listEmployees.output>['items'][number];
const f = addEmployee.input.shape;
const addSchema = z.object({ code: f.code, name: f.name, phone: optional(z.string()).pipe(f.phone), email: optional(z.string()).pipe(f.email),
  designation: optional(z.string()).pipe(f.designation), joinedOn: optional(z.string()).pipe(f.joinedOn) })
  // A date box gives a half-typed date as empty, which would add them with no joining date: only the box itself can tell.
  .transform((v, ctx) => {
    if (typeof document !== 'undefined' && document.querySelector<HTMLInputElement>('input[name="joinedOn"]')?.validity.badInput === true) {
      ctx.addIssue({ code: 'custom', path: ['joinedOn'], message: t('hr.employees.joinedPartial') });
    }
    return v;
  });

export default function EmployeesPage() {
  const { permissions } = useMe();
  const may = permissions.includes('employees:read');
  const status = useShowFromUrl(['inactive'] as const) === 'inactive' ? 'inactive' : 'active';
  const [search, setSearch] = useState('');
  const list = useApiList(listEmployees, { filter: { status, ...(search === '' ? {} : { search }) } }, { enabled: may });
  const [adding, setAdding] = useState(false);
  const add = useApiMutation(addEmployee, { invalidates: [listEmployees] });
  const router = useRouter();
  const empty = search !== '' ? t('kit.filter.none') : t(status === 'active' ? 'hr.employees.empty' : 'hr.employees.emptyLeft');
  const columns: Column<Employee>[] = [
    { id: 'code', header: t('hr.col.code'), cell: (e) => <Link href={`/hr/employees/${e.id}`}>{e.code}</Link> },
    { id: 'name', header: t('hr.col.name'), cell: (e) => e.name },
    { id: 'designation', header: t('hr.col.designation'), cell: (e) => e.designation ?? t('hr.none') },
    { id: 'phone', header: t('hr.col.phone'), cell: (e) => <Pii value={e.phone ?? t('hr.none')} /> },
  ];
  if (!may) return <><h1>{t('hr.employees.title')}</h1><p className="admin-notice">{t('hr.cannot')}</p></>;
  return (
    <>
      <div className="page-head">
        <h1>{t('hr.employees.title')}</h1>
        {permissions.includes('employees:write') ? <button type="button" className="kit-button kit-button-primary" onClick={() => setAdding(true)}>{t('hr.employees.add')}</button> : null}
      </div>
      <div className="admin-toolbar">
        <ChoiceButtons<'active' | 'inactive'> label={t('hr.employees.status')} value={status} onChange={(v) => chooseInUrl({ status: v === 'active' ? undefined : v })}
          options={[{ value: 'active', label: t('hr.employees.active') }, { value: 'inactive', label: t('hr.employees.left') }]} />
        <SearchBox label={t('hr.employees.search')} action={t('admin.audit.apply')} onSearch={setSearch} />
      </div>
      {/* Said aloud when nothing is found: the empty state alone is silent. */}
      <p role="status" className="visually-hidden">{!list.isPending && list.items.length === 0 ? empty : ''}</p>
      <DataTable caption={t('hr.employees.title')} columns={columns} rowKey={(e) => e.id} list={list} empty={empty} rowFilter={false} />

      <FormDialog open={adding} onOpenChange={setAdding} title={t('hr.employees.add')} schema={addSchema} messages={HR_MESSAGES}
        defaultValues={{ code: '', name: '', phone: '', email: '', designation: '', joinedOn: '' }} cancel={t('admin.cancel')} action={t('hr.employees.add')}
        onSubmit={async (v) => {
          const { id } = await add.submit(v);
          router.push(`/hr/employees/${id}`);
        }}>
        <TextField name="code" label={t('hr.hiring.code')} autoComplete="off" />
        <TextField name="name" label={t('hr.col.name')} autoComplete="off" />
        <TextField name="phone" label={t('hr.col.phone')} type="tel" autoComplete="off" />
        <TextField name="email" label={t('hr.col.email')} type="email" autoComplete="off" />
        <TextField name="designation" label={t('hr.col.designation')} autoComplete="off" />
        <TextField name="joinedOn" label={t('hr.hiring.joinedOn')} type="date" />
      </FormDialog>
    </>
  );
}
