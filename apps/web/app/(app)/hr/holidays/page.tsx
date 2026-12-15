'use client';
// Holidays (RAD-214, hr:setup): paid days nobody works; every month's view shows them.
import { addHoliday, listHolidays } from '@radcore/lib-hr/contract';
import { useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import type { z } from 'zod';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';
import { HR_MESSAGES } from '../shared.ts';
import { formatDate } from '@radcore/lib-common';

type Holiday = z.output<typeof listHolidays.output>['items'][number];

export default function HolidaysPage() {
  const q = useApiQuery(listHolidays, {});
  const add = useApiMutation(addHoliday, { invalidates: [listHolidays] });
  const [open, setOpen] = useState(false);
  const mayAdd = useMe().permissions.includes('hr:setup');
  const columns: Column<Holiday>[] = [
    { id: 'day', header: t('hr.hol.col.day'), cell: (h) => formatDate(h.day) },
    { id: 'name', header: t('hr.hol.col.name'), cell: (h) => h.name },
  ];
  return (
    <>
      <h1>{t('hr.hol.title')}</h1>
      <p>{t('hr.hol.intro')}</p>
      {mayAdd ? <button type="button" className="kit-button" onClick={() => setOpen(true)}>{t('hr.hol.add')}</button> : null}
      <DataTable caption={t('hr.hol.title')} columns={columns} rowKey={(h) => h.id} empty={t('hr.hol.empty')} list={wholeList(q, (d) => d.items)} />
      <FormDialog open={open} onOpenChange={setOpen} title={t('hr.hol.add.title')} schema={addHoliday.input} defaultValues={{ day: '', name: '' }}
        messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.hol.add')} onSubmit={async (v) => {
          await add.submit(v);
          setOpen(false);
          later(t('hr.hol.added'));
        }}>
        <TextField name="day" label={t('hr.hol.col.day')} type="date" />
        <TextField name="name" label={t('hr.hol.col.name')} autoComplete="off" />
      </FormDialog>
    </>
  );
}
