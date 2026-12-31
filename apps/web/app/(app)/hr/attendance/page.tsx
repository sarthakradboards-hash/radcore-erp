'use client';
// Attendance (RAD-214, ADR-014 §4): a month's totals per person. attendance:read sees everyone; anyone else sees
// themself and the people who report to them. A name opens that person's days.
import { indiaDate } from '@radcore/lib-common';
import { attendanceMonth } from '@radcore/lib-hr/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import { useMonthHint } from '../../../../components/ui/form/month-hint.ts';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';

type Row = z.output<typeof attendanceMonth.output>['items'][number];

export default function AttendancePage() {
  const [month, setMonth] = useState(indiaDate(new Date()).slice(0, 7));
  const hint = useMonthHint(t('hr.att.monthHint'));
  const q = useApiQuery(attendanceMonth, { month }, { enabled: /^\d{4}-\d{2}$/.test(month) });
  const num = (k: keyof Row & ('present' | 'halfDay' | 'absent' | 'late' | 'lateHalfDays' | 'weeklyOff' | 'holiday' | 'leave')) => (r: Row) => r[k];
  const columns: Column<Row>[] = [
    { id: 'name', header: t('hr.att.col.name'), cell: (r) => <Link href={`/hr/attendance/${r.id}?month=${month}`}>{r.code} {r.name}</Link> },
    { id: 'present', header: t('hr.att.col.present'), cell: num('present') },
    { id: 'half', header: t('hr.att.col.halfDay'), cell: num('halfDay') },
    { id: 'absent', header: t('hr.att.col.absent'), cell: num('absent') },
    { id: 'late', header: t('hr.att.col.late'), cell: num('late') },
    { id: 'lateHalf', header: t('hr.att.col.lateHalf'), cell: num('lateHalfDays') },
    { id: 'off', header: t('hr.att.col.weeklyOff'), cell: num('weeklyOff') },
    { id: 'holiday', header: t('hr.att.col.holiday'), cell: num('holiday') },
    { id: 'leave', header: t('hr.att.col.leave'), cell: num('leave') },
  ];
  return (
    <>
      <h1>{t('hr.att.title')}</h1>
      <p>{t('hr.att.intro')}</p>
      <label>{t('hr.att.month')} <input type="month" value={month} placeholder={t('hr.att.monthHint')} aria-describedby={hint === undefined ? undefined : 'month-hint'} onChange={(e) => setMonth(e.target.value)} /></label>
      {hint === undefined ? null : <p id="month-hint">{hint}</p>}
      <DataTable caption={t('hr.att.title')} columns={columns} rowKey={(r) => r.id} empty={t('hr.att.empty')} list={wholeList(q, (d) => d.items)} />
    </>
  );
}
