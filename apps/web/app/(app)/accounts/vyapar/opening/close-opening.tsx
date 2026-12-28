'use client';
// Closing the opening import (RAD-170 on RAD-162's close; ADR-009 §14), under migration:approve, once the owner has
// signed the tie-out. Nothing reopens it, so it asks first.
import { closeOpeningContract } from '@radcore/lib-accounts/contract';
import { listOpeningBalances } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import '../../../../../components/ui/form/form.css'; // .kit-button, .kit-actions
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { CLOSE_MESSAGES } from './close-values.ts';

/** `waiting`: a document still to be approved or rejected, which closing would strand. Stays mounted once closed, showing nothing, so its dialog isn't pulled from under it. `onRefused` re-reads the
 * list (someone else may have closed it meanwhile); `onGone` takes focus when the button goes. */
export function CloseOpening({ closed, waiting, onRefused, onGone }: {
  closed: boolean; waiting: string | undefined; onRefused: () => void; onGone: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const close = useApiMutation(closeOpeningContract, { invalidates: [listOpeningBalances] });
  const button = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && closed) onGone();
    wasOpen.current = !closed;
  }, [closed, onGone]);
  // The dialog hands focus back to the button; if closing has taken it away, the heading takes it instead.
  const changed = (open: boolean) => {
    setAsking(open);
    if (!open) setTimeout(() => { if (button.current?.isConnected !== true) onGone(); }, 0);
  };
  return (
    <>
      {closed ? null : waiting !== undefined ? (
        <p>{t('books.vyapar.close.waiting')} <Link href={`/accounts/vyapar/opening/${waiting}`}>{t('books.vyapar.close.decide')}</Link></p>
      ) : (
        <>
          <p>{t('books.vyapar.close.intro')}</p>
          <div className="kit-actions">
            <button ref={button} type="button" className="kit-button" onClick={() => setAsking(true)}>{t('books.vyapar.close')}</button>
          </div>
        </>
      )}
      <ConfirmDialog open={asking} onOpenChange={changed} messages={CLOSE_MESSAGES} title={t('books.vyapar.close.title')}
        body={t('books.vyapar.close.body')} action={t('books.vyapar.close')} done={t('books.vyapar.close.done')}
        onConfirm={async () => { await close.submit({}).catch((e: unknown) => { onRefused(); throw e; }); }} />
    </>
  );
}
