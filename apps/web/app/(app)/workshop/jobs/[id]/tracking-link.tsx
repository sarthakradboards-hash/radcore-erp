'use client';
// A fresh tracking link for the customer (jobs:share, W5 RAD-184): made on a click, its address shown this once since only its
// hash is kept. Sending it by WhatsApp is the next part.
import { shareJob } from '@radcore/lib-service/contract';
import { useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';

/** The header's button, and what it leaves on the page: the address, or that it failed. */
export function useTrackingLink(id: string) {
  const may = useMe().permissions.includes('jobs:share');
  const make = useApiMutation(shareJob, {});
  const [address, setAddress] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  if (!may) return null;
  return {
    button: (
      <button type="button" className="kit-button" aria-disabled={make.isPending}
        onClick={() => {
          if (make.isPending) return;
          setFailed(false);
          setCopied(false);
          make.submit({ id }).then((r) => { setAddress(`${window.location.origin}${r.path}`); later(t('service.track.made')); }, () => setFailed(true));
        }}>{t('service.track.make')}</button>
    ),
    rest: !failed && address === null ? undefined : (
      <div className="record-full">
      {failed ? <p role="alert" className="kit-form-alert">{t('service.err.unknown')}</p> : null}
      {address === null ? null : (
        <div className="kit-field">
          <label htmlFor="track-link">{t('service.track.address')}</label>
          <input id="track-link" type="text" readOnly value={address} onFocus={(e) => e.currentTarget.select()} aria-describedby="track-once" />
          <button type="button" className="kit-button" onClick={() => void navigator.clipboard.writeText(address).then(() => { setCopied(true); later(t('service.track.copied')); }, () => later(t('service.track.copyFailed')))}>
            {t(copied ? 'service.track.copied' : 'service.track.copy')}</button>
          <span id="track-once" className="kit-field-hint">{t('service.track.once')}</span>
        </div>
      )}
      </div>
    ),
  };
}
