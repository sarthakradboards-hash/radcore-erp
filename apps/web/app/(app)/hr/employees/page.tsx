'use client';
// The employees (RAD-212 on RAD-92's list, employees:read): by code, a page at a time; phone masked without pii:read.
// Searched and filtered by the server (RAD-271): Active or Left is in the address, so the menu link, Back and a reload agree
// with the list; the search text stays out (ADR-001). employees:write adds one here, without Hiring, then opens their page
// (employee-form.tsx).
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { listEmployees } from '@radcore/lib-hr/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { SearchBox } from '../../../../components/ui/form/search-box.tsx';
import { Pii } from '../../../../components/ui/masked.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../admin/shared.tsx';
import { chooseInUrl, useShowFromUrl } from '../../show-from-url.ts';
import { EmployeeForm } from './employee-form.tsx';

type Employee = z.output<typeof listEmployees.output>['items'][number];
export default function EmployeesPage() {
  const { permissions } = useMe();
  const may = permissions.includes('employees:read');
  const status = useShowFromUrl(['inactive'] as const) === 'inactive' ? 'inactive' : 'active';
  const [search, setSearch] = useState('');
  const list = useApiList(listEmployees, { filter: { status, ...(search === '' ? {} : { search }) } }, { enabled: may });
  const [adding, setAdding] = useState(false);
  const empty = search !== '' ? t('kit.filter.none') : t(status === 'active' ? 'hr.employees.empty' : 'hr.employees.emptyLeft');
  const columns: Column<Employee>[] = [
    { id: 'code', header: t('hr.col.code'), cell: (e) => <Link href={`/hr/employees/${e.id}`}>{e.code}</Link> },
    { id: 'name', header: t('hr.col.name'), cell: (e) => e.name },
    { id: 'designation', header: t('hr.col.designation'), cell: (e) => e.designation ?? t('hr.none') },
    { id: 'phone', header: t('hr.col.phone'), cell: (e) => <Pii value={e.phone ?? t('hr.none')} /> },
  ];
  if (!may) return <PageState title={t('hr.employees.title')} action={<HomeLink />}><p>{t('hr.cannot')}</p></PageState>;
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

      {adding ? <EmployeeForm onClose={() => setAdding(false)} /> : null}
    </>
  );
}
