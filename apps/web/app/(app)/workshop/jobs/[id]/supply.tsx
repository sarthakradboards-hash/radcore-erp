'use client';
// The Parts tab's supply section (W6 RAD-185, jobs:work): a part marked "needs ordering" with its expected date, received or
// cancelled, resume by hand, and the parts of the approved estimate fitted from stock. Never a price. Every save refreshes the card.
import { formatDate } from '@radcore/lib-common';
import { cancelJobPartOrder, fitJobPart, getJob, getJobSupply, listBlockedOnParts, listJobParts, orderJobPart, receiveJobPart, resumeJobRepair } from '@radcore/lib-service/contract';
import { useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';

const refresh = [getJob, getJobSupply, listBlockedOnParts] as const;
const OWN = new Set(['wrong_status', 'not_approved', 'already_fitted', 'places_not_set', 'not_enough_stock']);
/** The refusal in the screen's words where it has them, else the server's own message. */
const say = (e: unknown) => (e instanceof ApiError ? (OWN.has(e.code) ? t(`supply.err.${e.code}` as MessageKey) : e.envelope.message) : t('service.err.unknown'));
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function Supply({ id, status }: { id: string; status: string }) {
  const may = useMe().permissions.includes('jobs:work');
  const supply = useApiQuery(getJobSupply, { id });
  const parts = useApiQuery(listJobParts, { id }, { enabled: may });
  const order = useApiMutation(orderJobPart, { invalidates: refresh });
  const receive = useApiMutation(receiveJobPart, { invalidates: refresh });
  const cancel = useApiMutation(cancelJobPartOrder, { invalidates: refresh });
  const resume = useApiMutation(resumeJobRepair, { invalidates: refresh });
  const fit = useApiMutation(fitJobPart, { invalidates: refresh });
  const [ordering, setOrdering] = useState(false);
  const [itemId, setItemId] = useState('');
  const [count, setCount] = useState('1');
  const [expected, setExpected] = useState('');
  const [serials, setSerials] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const data = supply.data;
  if (data === undefined) return null;
  // The failure is shown beside the work, and the screen reader hears what was done.
  const run = (go: () => Promise<unknown>, done: string) => { setError(null); go().then(() => later(done), (e: unknown) => setError(say(e))); };
  const open = ['diagnosis', 'quote', 'approval', 'repair', 'parts'].includes(status);
  const mayFit = may && ['repair', 'parts'].includes(status);
  return (
    <>
      <h2>{t('supply.title')}</h2>
      <div role="status">{error}</div>
      {data.orders.length === 0 ? <p>{t('supply.none')}</p> : (
        <ul>
          {data.orders.map((o) => (
            <li key={o.id}>
              {t('supply.line', { name: o.name, sku: o.sku, n: String(o.count), state: t(`supply.state.${o.status}` as MessageKey) })}
              {o.status === 'on_order' ? `, ${o.expectedOn === null ? t('supply.noDate') : t('supply.expected', { date: formatDate(o.expectedOn) })}` : ''}
              {o.late ? `, ${t('supply.late')}` : ''}{' '}
              {!may || o.status !== 'on_order' ? null : (
                <>
                  <button type="button" className="kit-button" aria-label={t('supply.receivedFor', { name: o.name })}
                    onClick={() => run(() => receive.submit({ id, orderId: o.id }), t('supply.done'))}>{t('supply.received')}</button>{' '}
                  <button type="button" className="kit-button" aria-label={t('supply.cancelFor', { name: o.name })}
                    onClick={() => run(() => cancel.submit({ id, orderId: o.id }), t('supply.done'))}>{t('supply.cancel')}</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {may && status === 'parts' ? <button type="button" className="kit-button" onClick={() => run(() => resume.submit({ id }), t('supply.done'))}>{t('supply.resume')}</button> : null}
      {!may || !open ? null : !ordering ? (
        <button type="button" className="kit-button" aria-expanded="false" onClick={() => setOrdering(true)}>{t('supply.order')}</button>
      ) : (
        <form onSubmit={(e) => {
          e.preventDefault();
          if (itemId === '' || (expected !== '' && !DATE.test(expected))) { setError(expected !== '' && !DATE.test(expected) ? t('supply.err.date') : t('supply.choose')); return; }
          run(async () => { await order.submit({ id, itemId, count: Number(count), expectedOn: expected === '' ? null : expected }); setItemId(''); setCount('1'); setExpected(''); setOrdering(false); }, t('supply.ordered'));
        }}>
          <label>{t('supply.part')}{' '}
            <select value={itemId} onChange={(e) => setItemId(e.target.value)}>
              <option value="">{t('supply.choose')}</option>
              {(parts.data?.parts ?? []).map((p) => <option key={p.itemId} value={p.itemId}>{p.name} ({p.sku})</option>)}
            </select></label>{' '}
          <label>{t('supply.count')}{' '}
            <input type="number" min={1} max={99} value={count} onChange={(e) => setCount(e.target.value)} /></label>{' '}
          <label>{t('supply.date')}{' '}
            <input type="date" value={expected} onChange={(e) => setExpected(e.target.value)} /></label>{' '}
          <button type="submit" className="kit-button" aria-disabled={order.isPending || undefined}>{t('supply.place')}</button>
        </form>
      )}
      <h2>{t('supply.fit.title')}</h2>
      {data.fit.length === 0 ? <p>{t('supply.fit.none')}</p> : (
        <ul>
          {data.fit.map((p) => (
            <li key={p.itemId}>
              {t('supply.fit.line', { name: p.name, sku: p.sku, n: String(p.count) })}{' '}
              {p.fitted ? t('supply.fit.fitted') : !mayFit ? null : (
                <>
                  <label>{t('supply.fit.serials', { name: p.name })}{' '}
                    <input type="text" value={serials[p.itemId] ?? ''} onChange={(e) => setSerials({ ...serials, [p.itemId]: e.target.value })} /></label>{' '}
                  <button type="button" className="kit-button" aria-label={t('supply.fit', { name: p.name })}
                    onClick={() => run(() => fit.submit({ id, itemId: p.itemId, batches: [], serials: (serials[p.itemId] ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '') }), t('supply.fit.done'))}>
                    {t('supply.fit', { name: p.name })}</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
