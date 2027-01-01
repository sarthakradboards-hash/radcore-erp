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
  if (!may) return null;
  return {
    button: (
      <button type="button" className="kit-button" aria-disabled={make.isPending}
        onClick={() => {
          if (make.isPending) return;
          setFailed(false);
          make.submit({ id }).then((r) => { setAddress(`${window.location.origin}${r.path}`); later(t('service.track.made')); }, () => setFailed(true));
        }}>{t('service.track.make')}</button>
    ),
    rest: !failed && address === null ? undefined : (
      <div>
      {failed ? <p role="alert" className="kit-form-alert">{t('service.err.unknown')}</p> : null}
      {address === null ? null : (
        <p>
          <label>{t('service.track.address')}{' '}
            <input type="text" readOnly value={address} onFocus={(e) => e.currentTarget.select()} aria-describedby="track-once" /></label>
          <span id="track-once" className="kit-field-hint"> {t('service.track.once')}</span>
        </p>
      )}
      </div>
    ),
  };
}
