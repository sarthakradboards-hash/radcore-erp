'use client';
// The new-job alarm (RAD-182): a banner for a technician's new jobs that stays, and beeps, until they say "Got it" (kept
// in the job's audit trail). A reassignment takes the job off their list, so the banner goes at the next refresh. It
// asks only for people who hold jobs:work; the server returns only their own jobs.
import { ackJobAlarm, getJobAlarm } from '@radcore/lib-service/contract';
import { useEffect } from 'react';
import { useApiMutation, useApiQuery } from '../../lib/api/query.ts';
import { t } from '../../lib/i18n/index.ts';
import { useMe } from './session-provider.tsx';
import './job-alarm.css';

const ALARM_MS = 10_000;

/** A short beep. A browser may refuse sound before the person has used the page; the banner still shows. */
function beep() {
  try {
    const ac = new AudioContext();
    const osc = ac.createOscillator();
    osc.connect(ac.destination);
    osc.frequency.value = 880;
    osc.start();
    osc.stop(ac.currentTime + 0.25);
    osc.onended = () => void ac.close();
  } catch { /* no sound available */ }
}

export function JobAlarm() {
  const may = useMe().permissions.includes('jobs:work');
  const q = useApiQuery(getJobAlarm, {}, { enabled: may, refetchInterval: ALARM_MS, staleTime: ALARM_MS });
  const seen = useApiMutation(ackJobAlarm, { invalidates: [getJobAlarm] });
  const jobs = q.data?.jobs ?? [];
  useEffect(() => {
    if (jobs.length === 0) return undefined;
    beep();
    const timer = setInterval(beep, 5000);
    return () => clearInterval(timer);
  }, [jobs.length]);
  if (!may || jobs.length === 0) return null;
  return (
    <section className="admin-notice job-alarm" role="alert" aria-label={t('tech.alarm.title')}>
      <h2>{t('tech.alarm.title')}</h2>
      <ul>
        {jobs.map((j) => (
          <li key={j.id}>
            {t('tech.alarm.job', { number: j.number, model: j.model })}{' '}
            <button type="button" className="kit-button" aria-label={t('tech.alarm.gotItFor', { number: j.number })}
              aria-disabled={seen.isPending} onClick={() => { if (!seen.isPending) void seen.submit({ id: j.id }).catch(() => undefined); }}>{t('tech.alarm.gotIt')}</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
