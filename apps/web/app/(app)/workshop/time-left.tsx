// A job's deadline as a bar (RAD-186, ADR-011 §8): the time left of the time allowed, with its state in words as well as
// colour, and how long the job has been open. The server works both out; this only shows them.
import type { getJob } from '@radcore/lib-service/contract';
import type { z } from 'zod';
import { t, type MessageKey } from '../../../lib/i18n/index.ts';
import './time-left.css';

type Clock = NonNullable<z.output<typeof getJob.output>['clock']>;
type Open = NonNullable<z.output<typeof getJob.output>['daysOpen']>;

/** "3 days 4 hours", "5 hours", "20 minutes": the biggest two units, for a time left or overdue by. */
function span(ms: number): string {
  const minutes = Math.floor(Math.abs(ms) / 60_000);
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  if (d > 0) return t('jobs.clock.daysHours', { d: String(d), h: String(h) });
  return h > 0 ? t('jobs.clock.hours', { h: String(h) }) : t('jobs.clock.minutes', { m: String(minutes % 60) });
}

export function TimeLeft({ clock }: { clock: Clock | null }) {
  if (clock === null) return <span>—</span>;
  // An overdue job's state word is the sentence itself: "Overdue by 3 h".
  const label = clock.leftMs < 0 ? t('jobs.clock.over', { span: span(clock.leftMs) }) : `${t(`jobs.clock.state.${clock.state}` as MessageKey)}: ${t('jobs.clock.left', { span: span(clock.leftMs) })}`;
  const full = Math.max(0, Math.min(1, clock.leftMs / clock.allowedMs));
  return (
    <span className={`time-left time-left-${clock.state}`}>
      <progress max={100} value={Math.round(full * 100)} aria-label={t(`jobs.clock.kind.${clock.kind}` as MessageKey)} />
      {' '}{label}
    </span>
  );
}

export function OpenFor({ open }: { open: Open | null }) {
  return open === null ? <span>—</span> : <span className={`open-for open-for-${open.band}`}>{open.days === 1 ? t('jobs.clock.open.one') : t('jobs.clock.open', { n: String(open.days) })} ({t(`jobs.clock.band.${open.band}` as MessageKey)})</span>;
}
