'use client';
// The employees (RAD-212 on RAD-92's list, employees:read): by code, a page at a time; phone masked without pii:read.
import { listEmployees } from '@radcore/lib-hr/contract';
import Link from 'next/link';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { Pii } from '../../../../components/ui/masked.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';

type Employee = z.output<typeof listEmployees.output>['items'][number];

export default function EmployeesPage() {
  const may = useMe().permissions.includes('employees:read');
  const list = useApiList(listEmployees, { filter: { status: 'active' } }, { enabled: may });
  const columns: Column<Employee>[] = [
    { id: 'code', header: t('hr.col.code'), cell: (e) => <Link href={`/hr/employees/${e.id}`}>{e.code}</Link> },
    { id: 'name', header: t('hr.col.name'), cell: (e) => e.name },
    { id: 'designation', header: t('hr.col.designation'), cell: (e) => e.designation ?? t('hr.none') },
    { id: 'phone', header: t('hr.col.phone'), cell: (e) => <Pii value={e.phone ?? t('hr.none')} /> },
  ];
  if (!may) return <><h1>{t('hr.employees.title')}</h1><p className="admin-notice">{t('hr.cannot')}</p></>;
  return (
    <>
      <h1>{t('hr.employees.title')}</h1>
      <DataTable caption={t('hr.employees.title')} columns={columns} rowKey={(e) => e.id} list={list} empty={t('hr.employees.empty')} />
    </>
  );
}
