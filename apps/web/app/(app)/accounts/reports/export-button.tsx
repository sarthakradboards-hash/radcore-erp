'use client';
// A report as a CSV file (RAD-169 on RAD-160's exports; ADR-009 §13): the worker makes it from the report's own filter;
// the screen polls until it is ready and then offers the download. One export at a time a person, which the server holds.
// A page offers this only once its report has loaded, so a refusal only the report knows never fails the file unsaid.
import { downloadExport, getExport, type ExportContract } from '@radcore/lib-platform/contract';
import { useEffect, useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { failureText, refusalText } from './export-values.ts';
import { assignQuietly } from '../../../../components/ui/form/leave-guard.ts';

type Props = { contract: ExportContract; filter: Record<string, string> };

/** One run: where it stands, and its download once ready. */
function Run({ id, onSettled }: { id: string; onSettled: () => void }) {
  const [settled, setSettled] = useState(false);
  const q = useApiQuery(getExport, { id }, settled ? {} : { refetchInterval: 2000 });
  const download = useApiMutation(downloadExport);
  const [fetching, setFetching] = useState(false);
  const [problem, setProblem] = useState('');
  const run = q.data;
  // Polling stops once the worker has settled it (state set while rendering, React's pattern for derived state).
  if (!settled && run !== undefined && run.status !== 'queued') setSettled(true);
  // The parent's state can't be set while this renders.
  useEffect(() => {
    if (settled) onSettled();
  }, [settled, onSettled]);
  const fetchFile = async () => {
    setFetching(true);
    setProblem('');
    try {
      const { url } = await download.submit({ id });
      assignQuietly(url); // the link answers as an attachment, so the page stays
    } catch (e) {
      setProblem(refusalText(e));
    }
    setFetching(false);
  };
  return (
    <>
      <p role="status">{run?.status === 'failed' ? '' : t(run?.status === 'ready' ? 'reports.export.ready' : 'reports.export.making')}</p>
      {run?.status === 'failed' ? <p role="alert" className="kit-form-alert">{failureText(run.failure)}</p> : null}
      {q.error !== null && !settled ? <p role="alert" className="kit-form-alert">{t('reports.export.err.check')}</p> : null}
      {run?.status !== 'ready' ? null : (
        <button type="button" className="kit-button kit-button-primary" aria-disabled={fetching || undefined} aria-busy={fetching}
          onClick={() => { if (!fetching) void fetchFile(); }}>{t('reports.export.download')}</button>
      )}
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
    </>
  );
}

function Export({ contract, filter }: Props) {
  const start = useApiMutation(contract.start);
  const [runId, setRunId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const ask = async () => {
    setBusy(true);
    setRunId(null);
    setProblem('');
    try {
      const { exportId } = await start.submit({ filter });
      setRunId(exportId);
    } catch (e) {
      setProblem(refusalText(e));
      setBusy(false);
    }
  };
  return (
    <div className="report-export">
      {/* aria-disabled, not disabled, which would drop the button's focus while the file is made. */}
      <button type="button" className="kit-button" aria-disabled={busy || undefined} aria-busy={busy}
        onClick={() => { if (!busy) void ask(); }}>{t('reports.export.start')}</button>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {runId === null ? null : <Run key={runId} id={runId} onSettled={() => setBusy(false)} />}
    </div>
  );
}

export function ExportButton({ contract, filter }: Props) {
  if (!useMe().permissions.includes(contract.perm)) return null;
  // Other dates start afresh: the last file was for the old ones.
  return <Export key={JSON.stringify(filter)} contract={contract} filter={filter} />;
}
