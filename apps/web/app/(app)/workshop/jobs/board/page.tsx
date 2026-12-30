'use client';
// The jobs board (RAD-225, jobs:read at the person's scope): the open jobs in a column for each stage, as on the leads board.
// A job changes stage through its own steps (a diagnosis, an estimate, repair done), each with the server's rules and its
// reasons, so a card here is a link to its page rather than something dragged. One read feeds every column. Who holds a
// job is the exception: its card has the assign dialog (RAD-247).
import { HomeLink, PageState } from '../../../../../components/ui/page-state.tsx';
import { getJobQueue, OPEN_JOB_STATUSES } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { Board, BoardColumn, ViewSwitch } from '../../../../../components/ui/record/board.tsx';
import { PageHead } from '../../../../../components/ui/page/page-head.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { AssignTechnician } from '../../assign-technician.tsx';
import { TimeLeft } from '../../time-left.tsx';

export default function JobBoardPage() {
  const { permissions } = useMe();
  const may = permissions.includes('jobs:read');
  // The time left is the server's, so the board asks again each minute.
  const q = useApiQuery(getJobQueue, {}, { enabled: may, refetchInterval: 60_000 });
  if (!may) return <PageState title={t('jobs.board.title')} action={<HomeLink />}><p>{t('jobs.cannot')}</p></PageState>;
  // A failed refresh keeps the cards already drawn: the error shows only while there is nothing to show.
  const failed = q.data === undefined && q.error !== null;
  return (
    <>
      <PageHead title={t('jobs.board.title')} intro={t('jobs.board.intro')} actions={<>
        <ViewSwitch on="board" list="/workshop/jobs" board="/workshop/jobs/board" />
        {permissions.includes('jobs:intake') ? <Link className="kit-button kit-button-primary" href="/workshop/jobs/new">{t('jobs.new')}</Link> : null}
      </>} />
      <Board>
        {OPEN_JOB_STATUSES.map((s) => {
          const jobs = (q.data?.jobs ?? []).filter((j) => j.status === s);
          return (
            <BoardColumn key={s} stage={s} tally title={t(`jobs.status.${s}` as MessageKey)} failed={failed ? q.error : null} pending={q.data === undefined && !failed}
              count={jobs.length} empty={t('jobs.board.empty')}>
              {jobs.map((j) => (
                <li key={j.id} className="board-card">
                  <p><strong><Link href={`/workshop/jobs/${j.id}`}>{j.number ?? '—'}</Link></strong></p>
                  <p>{j.customer ?? '—'}</p>
                  <p className="kit-field-hint">{j.model}</p>
                  <TimeLeft clock={j.clock} />
                  <AssignTechnician jobId={j.id} status={j.status} />
                </li>
              ))}
            </BoardColumn>
          );
        })}
      </Board>
    </>
  );
}
