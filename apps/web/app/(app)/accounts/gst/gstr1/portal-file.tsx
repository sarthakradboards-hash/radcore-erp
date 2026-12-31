'use client';
// The month's GSTR-1 as GSTN's portal file (RAD-169 on RAD-163's getGstr1File; ADR-010 §10), under gst:returns. It is
// built when asked for and saved under the server's name. A refusal lists every problem, and there is no file.
import { getGstr1File } from '@radcore/lib-gst/contract';
import { useId, useState } from 'react';
import { announce } from '../../../../../components/ui/live-region.tsx';
import '../../../../../components/ui/form/form.css';
import { ApiError, callContract } from '../../../../../lib/api-client.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { noteSignedOut } from '../../../../../lib/session/signed-out.ts';
import { problemLines } from './portal-file-values.ts';
import { monthText } from '../../../../../lib/month.ts';

/** How long the file's address lives: the download has read it by then. */
const REVOKE_AFTER_MS = 60_000;

function save(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}

export function PortalFile({ month }: { month: string }) {
  const headingId = useId();
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const download = async () => {
    setBusy(true);
    setProblems([]);
    try {
      const { fileName, file } = await callContract(getGstr1File, { month });
      save(fileName, JSON.stringify(file));
      announce(t('gst.file.done', { name: fileName }));
    } catch (e) {
      noteSignedOut(e); // a signed-out session opens the sign-in dialog, as any other read does
      setProblems(e instanceof ApiError ? problemLines(e.envelope) : [t('gst.file.err.offline')]);
    }
    setBusy(false);
  };
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId}>{t('gst.file.title')}</h2>
      <p>{t('gst.file.intro')}</p>
      {/* aria-disabled, not disabled, which would drop the button's focus while the file is built. */}
      <button type="button" className="kit-button" aria-disabled={busy || undefined} aria-busy={busy}
        onClick={() => { if (!busy) void download(); }}>{t('gst.file.download', { month: monthText(month) })}</button>
      {problems.length === 0 ? null : (
        <div role="alert" className="kit-form-alert">
          <p>{t('gst.file.refused')}</p>
          <ul>{problems.map((p, n) => <li key={`${n}-${p}`}>{p}</li>)}</ul>
        </div>
      )}
    </section>
  );
}
