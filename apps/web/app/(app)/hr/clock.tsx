'use client';
// The clock in My work (RAD-214, ADR-014 §4): clock in, clock out, on the server's time. Nothing shows for a person with
// no employee record.
import { formatMoment } from '@radcore/lib-common';
import { clock, myClock } from '@radcore/lib-hr/contract';
import Link from 'next/link';
import { useState } from 'react';
import { announce } from '../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { failure } from './shared.ts';

export function ClockCard() {
  const q = useApiQuery(myClock, {});
  const go = useApiMutation(clock, { invalidates: [myClock] });
  const [problem, setProblem] = useState('');
  if (q.data?.linked !== true) return null;
  const { clockIn, clockOut, late } = q.data;
  const open = clockIn !== null && clockOut === null;
  const press = (direction: 'in' | 'out') => {
    setProblem('');
    go.submit({ direction }).then(() => announce(t('hr.clock.done')), (e: unknown) => setProblem(failure(e)));
  };
  const lateText = late ? t('hr.clock.late') : '';
  return (
    <section aria-labelledby="clock-title">
      <h2 id="clock-title">{t('hr.clock.title')}</h2>
      <p>{clockIn === null ? t('hr.clock.state.none') : open ? t('hr.clock.state.in', { at: formatMoment(clockIn), late: lateText })
        : t('hr.clock.state.out', { at: formatMoment(clockIn), out: formatMoment(clockOut ?? clockIn), late: lateText })}</p>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      <button type="button" className="kit-button" aria-disabled={go.isPending} onClick={() => { if (!go.isPending) press(open ? 'out' : 'in'); }}>
        {open ? t('hr.clock.out') : t('hr.clock.in')}
      </button>
      {/* Everyone with an employee record reaches their own month, and a manager their team's, from here. */}
      <p><Link href="/hr/attendance">{t('hr.att.title')}</Link></p>
    </section>
  );
}
