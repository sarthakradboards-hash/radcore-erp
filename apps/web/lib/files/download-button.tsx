'use client';
import { useState } from 'react';
import { ApiError, callContract } from '../api/client.ts';
import { assignQuietly } from '../../components/ui/form/leave-guard.ts';
import type { purchaseBillFiles } from '@radcore/lib-platform/contract';

/** A record's file as it came: a short-lived link from the server, followed in this tab. A refusal is said, not lost. */
export function DownloadButton({ files, id, label, failed }: { files: Pick<typeof purchaseBillFiles, 'downloadLink'>; id: string; label: string; failed: string }) {
  const [problem, setProblem] = useState('');
  return (
    <>
      <button type="button" className="kit-button" onClick={() => {
        setProblem('');
        callContract(files.downloadLink, { id }, { idempotencyKey: crypto.randomUUID() }).then(({ url }) => assignQuietly(url))
          .catch((e: unknown) => setProblem(e instanceof ApiError ? e.envelope.message : failed));
      }}>{label}</button>
      {problem === '' ? null : <span role="alert" className="kit-form-alert">{problem}</span>}
    </>
  );
}
