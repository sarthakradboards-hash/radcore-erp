'use client';
// The Parts tab's supply section (W6 RAD-185, jobs:work): a part marked "needs ordering" with its expected date, received or
// cancelled, resume by hand, and the parts of the approved estimate fitted from stock. Never a price. Every save refreshes the card.
import { FailedNote } from '../../../../../components/ui/page-state.tsx';
import { formatDate } from '@radcore/lib-common';
import { cancelJobPartOrder, fitJobPart, getJob, getJobSupply, listBlockedOnParts, listJobParts, orderJobPart, receiveJobPart, resumeJobRepair } from '@radcore/lib-service/contract';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';

const refresh = [getJob, getJobSupply, listBlockedOnParts] as const;
const OWN = new Set(['wrong_status', 'not_approved', 'already_fitted', 'places_not_set', 'not_enough_stock', 'batch_short']);
/** The refusal in the screen's words where it has them, else the server's own message. */
const say = (e: unknown) => (e instanceof ApiError ? (e.code === 'batches_mismatch' ? t('supply.err.not_enough_stock') : OWN.has(e.code) ? t(`supply.err.${e.code}` as MessageKey) : e.code === 'not_a_part' ? t('service.err.not_a_part') : e.envelope.message) : t('service.err.unknown'));
const MESSAGES = { wrong_status: t('supply.err.wrong_status'), not_a_part: t('service.err.not_a_part') };
const orderSchema = z.object({
  itemId: z.string().min(1, t('supply.choose')),
  count: z.string().regex(/^[1-9]\d?$/, t('supply.err.count')),
  expectedOn: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, t('supply.err.date')),
});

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
  const [serials, setSerials] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  // Focus moves here when a save lands (the button that was pressed may be gone), and into the order form when it opens.
  const top = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => { if (ordering) form.current?.focus(); }, [ordering]);
  const data = supply.data;
  if (supply.error !== null) return <FailedNote error={supply.error} retry={supply.refetch} />;
  if (data === undefined) return null;
  // The failure is shown beside the work, and the screen reader hears what was done.
  const run = (go: () => Promise<unknown>, done: string) => { setError(null); go().then(() => { later(done); top.current?.focus(); }, (e: unknown) => setError(say(e))); };
  const open = ['diagnosis', 'quote', 'approval', 'repair', 'parts'].includes(status);
  const mayFit = may && ['repair', 'parts'].includes(status);
  return (
    <>
      <h2 ref={top} tabIndex={-1}>{t('supply.title')}</h2>
      <p role="alert" className="kit-form-alert">{error}</p>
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
        <button type="button" className="kit-button" onClick={() => setOrdering(true)}>{t('supply.order')}</button>
      ) : (
        <div ref={form} tabIndex={-1}>
        <Form schema={orderSchema} saved={false} messages={MESSAGES} defaultValues={{ itemId: '', count: '1', expectedOn: '' }}
          onSubmit={async (v) => {
            await order.submit({ id, itemId: v.itemId, count: Number(v.count), expectedOn: v.expectedOn === '' ? null : v.expectedOn });
            setOrdering(false);
            later(t('supply.ordered'));
            top.current?.focus();
          }}>
          <SelectField name="itemId" label={t('supply.part')} placeholder={t('supply.choose')}
            options={(parts.data?.parts ?? []).map((p) => ({ value: p.itemId, label: `${p.name} (${p.sku})` }))} />
          <TextField name="count" label={t('supply.count')} inputMode="numeric" />
          <TextField name="expectedOn" label={t('supply.date')} type="date" />
          <div className="kit-actions">
            <button type="button" className="kit-button" onClick={() => setOrdering(false)}>{t('workshop.cancel')}</button>
            <SubmitButton>{t('supply.place')}</SubmitButton>
          </div>
        </Form>
        </div>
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
