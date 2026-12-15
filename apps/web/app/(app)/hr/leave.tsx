'use client';
// Leave in My work (RAD-215, ADR-014 §5): the balances in days, the person's asks and their state, and "Ask for leave".
// Nothing shows for a person with no employee record.
import { formatDate } from '@radcore/lib-common';
import { askLeave, myLeave, waitingLeave } from '@radcore/lib-hr/contract';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '../../../components/shell/session-provider.tsx';
import type { z } from 'zod';
import { FormDialog } from '../../../components/ui/dialog/form-dialog.tsx';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../../components/ui/form/fields.tsx';
import { later } from '../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../lib/i18n/index.ts';
import { wholeList } from '../admin/workshop/shared.ts';
import { HR_MESSAGES } from './shared.ts';

type Mine = z.output<typeof myLeave.output>;
/** Days from halves: 3 is "1.5". */
export const days = (halves: number): string => String(halves / 2);

export function LeaveCard() {
  const q = useApiQuery(myLeave, {});
  const ask = useApiMutation(askLeave, { invalidates: [myLeave, waitingLeave] });
  const [open, setOpen] = useState(false);
  const mayDecide = useMe().permissions.includes('leave:approve');
  if (q.data?.linked !== true) return null;
  const types = q.data.onHand;
  const heldColumns: Column<Mine['onHand'][number]>[] = [
    { id: 'type', header: t('hr.leave.col.type'), cell: (b) => b.name },
    { id: 'days', header: t('hr.leave.col.balance'), cell: (b) => t('hr.leave.days', { n: days(b.halves) }) },
  ];
  const requests: Column<Mine['requests'][number]>[] = [
    { id: 'type', header: t('hr.leave.col.type'), cell: (r) => r.type },
    { id: 'when', header: t('hr.leave.col.when'), cell: (r) => (r.fromDay === r.toDay ? formatDate(r.fromDay) : `${formatDate(r.fromDay)} – ${formatDate(r.toDay)}`) },
    { id: 'days', header: t('hr.leave.col.days'), cell: (r) => days(r.halves) },
    { id: 'status', header: t('hr.leave.col.status'), cell: (r) => <>{t(`hr.leave.status.${r.status}` as MessageKey)}{r.reason === null ? '' : `: ${r.reason}`}</> },
  ];
  return (
    <section aria-labelledby="leave-title">
      <h2 id="leave-title">{t('hr.leave.title')}</h2>
      <DataTable caption={t('hr.leave.balances')} columns={heldColumns} rowKey={(b) => b.typeId} empty={t('hr.leave.none')} list={wholeList(q, (d) => d.onHand)} />
      <button type="button" className="kit-button" onClick={() => setOpen(true)}>{t('hr.leave.ask')}</button>{' '}
      {mayDecide || q.data.manages ? <Link href="/hr/leave">{t('hr.leave.toDecide')}</Link> : null}
      <DataTable caption={t('hr.leave.requests')} columns={requests} rowKey={(r) => r.id} empty={t('hr.leave.noRequests')} list={wholeList(q, (d) => d.requests)} />
      <FormDialog open={open} onOpenChange={setOpen} title={t('hr.leave.ask.title')} description={t('hr.leave.ask.intro')} schema={askLeave.input}
        defaultValues={{ typeId: '', fromDay: '', toDay: '', half: false, note: '' }} messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.leave.ask.action')}
        onSubmit={async (v) => {
          await ask.submit({ ...v, note: v.note === '' ? undefined : v.note });
          setOpen(false);
          later(t('hr.leave.asked'));
        }}>
        <SelectField name="typeId" label={t('hr.leave.col.type')} placeholder={t('hr.leave.choose')} options={types.map((x) => ({ value: x.typeId, label: x.name }))} />
        <TextField name="fromDay" label={t('hr.leave.from')} type="date" />
        <TextField name="toDay" label={t('hr.leave.to')} type="date" />
        <CheckboxField name="half" label={t('hr.leave.half')} />
        <TextAreaField name="note" label={t('hr.leave.note')} />
      </FormDialog>
    </section>
  );
}
