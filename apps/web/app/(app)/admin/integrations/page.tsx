'use client';
// Integrations (ADR-013, RAD-196): each outside source's status, and its deliveries, with a stuck one sent again. The
// server decides who may read and retry; no secret is ever shown or typed here, only whether one is set.
import { catchUpMetaLeads, checkMetaConnection } from '@radcore/lib-crm/contract';
import { listIntegrationDeliveries, listIntegrationSources, retryIntegrationDelivery } from '@radcore/lib-platform/contract';
import { formatMoment, type Out } from '@radcore/lib-common';
import { getChannelStockStatus } from '@radcore/lib-stock/contract';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../../lib/api-client.ts';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { ChoiceButtons } from '../shared.tsx';
import { wholeList } from '../workshop/shared.ts';

type Source = Out<typeof listIntegrationSources>['sources'][number];
type Delivery = Out<typeof listIntegrationDeliveries>['items'][number];
type Push = Out<typeof getChannelStockStatus>['failed'][number];
type Status = 'all' | 'stuck' | 'refused' | 'held';

/** A source's own words: the route its deliveries arrive on, named for the people who set it up. */
const sourceLabel = (source: string): string => source.includes('google') ? t('integrations.source.google') : source.includes('meta') ? t('integrations.source.meta')
    : source.includes('whatsapp') ? t('integrations.source.whatsapp') : source;
const moment = (at: string | null) => (at === null ? t('integrations.never') : formatMoment(at));
const META = 'POST /hooks/meta-leads';
/** A token that ends within this many days is warned of (ADR-013 §7, RC-213); the daily watch alerts on the same day. */
const WARN_DAYS = 14;
const DAY_MS = 86_400_000;
/** What the last connection check found, in words: working (with its end, warned of when near), or why not. */
function connection(c: Source['check']): string {
  if (c === null) return t('integrations.check.never');
  if (!c.ok) {
    return c.errorCode === 'token_missing' ? t('integrations.check.err.token_missing') : c.errorCode === 'token_rejected' ? t('integrations.check.err.token_rejected')
      : c.errorCode === 'unreachable' ? t('integrations.check.err.unreachable') : t('integrations.check.err.meta_error');
  }
  if (c.expiresAt === null) return t('integrations.check.ok');
  const days = Math.ceil((new Date(c.expiresAt).getTime() - Date.now()) / DAY_MS);
  return days <= WARN_DAYS ? t('integrations.check.soon', { date: formatMoment(c.expiresAt), days: String(Math.max(days, 0)) })
    : t('integrations.check.okUntil', { date: formatMoment(c.expiresAt) });
}

/** Without the read key the screen says so, rather than showing empty tables over two refusals. */
export default function IntegrationsPage() {
  return useMe().permissions.includes('integrations:read') ? <Integrations /> : <><h1>{t('integrations.title')}</h1><p>{t('integrations.noaccess')}</p></>;
}

/** The stock sent to the online store (RAD-199): when it last went, and the items whose last push failed. It asks only with the key
 * that reads it, so a person with the screen's read key alone sees nothing here. */
function StockPush() {
  const push = useApiQuery(getChannelStockStatus, {});
  const columns: Column<Push>[] = [
    { id: 'item', header: t('integrations.push.col.item'), cell: (f) => `${f.sku} ${f.name}` },
    { id: 'error', header: t('integrations.push.col.error'), cell: (f) => f.error },
    { id: 'at', header: t('integrations.push.col.at'), cell: (f) => formatMoment(f.at) },
  ];
  return (
    <>
      <h2>{t('integrations.push.title')}</h2>
      {push.data === undefined ? null : <p>{t('integrations.push.last', { when: moment(push.data.lastPushAt) })}</p>}
      <DataTable caption={t('integrations.push.failed')} columns={columns} rowKey={(f) => f.itemId} empty={t('integrations.push.empty')}
        list={wholeList(push, (d) => d.failed)} />
    </>
  );
}

function Integrations() {
  const mayManage = useMe().permissions.includes('integrations:manage');
  // A check runs in the worker, so the sources are read again for a little while after one is asked for.
  const [checking, setChecking] = useState(false);
  const sources = useApiQuery(listIntegrationSources, {}, checking ? { refetchInterval: 2000 } : {});
  useEffect(() => {
    if (!checking) return undefined;
    const timer = setTimeout(() => setChecking(false), 15_000);
    return () => clearTimeout(timer);
  }, [checking]);
  const check = useApiMutation(checkMetaConnection);
  const [asked, setAsked] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('all');
  const [source, setSource] = useState<string | undefined>();
  const list = useApiList(listIntegrationDeliveries, { filter: { ...(source === undefined ? {} : { source }), ...(status === 'all' ? {} : { status }) } });
  const retry = useApiMutation(retryIntegrationDelivery, { invalidates: [listIntegrationDeliveries, listIntegrationSources] });
  const [said, setSaid] = useState<string | null>(null);
  const catchUp = useApiMutation(catchUpMetaLeads);
  const statusLine = useRef<HTMLDivElement>(null);
  const mayRetry = useMe().permissions.includes('integrations:retry');

  const sourceColumns: Column<Source>[] = [
    { id: 'source', header: t('integrations.col.source'), cell: (s) => (
      <button type="button" className="kit-button" aria-pressed={source === s.source}
        onClick={() => setSource(source === s.source ? undefined : s.source)}>{sourceLabel(s.source)}</button>
    ) },
    { id: 'secret', header: t('integrations.col.secret'), cell: (s) => (s.secretSet === null ? t('integrations.secret.none')
      : s.secretSet ? t('integrations.secret.set') : t('integrations.secret.unset')) },
    { id: 'last', header: t('integrations.col.last'), cell: (s) => moment(s.lastDeliveryAt) },
    { id: 'test', header: t('integrations.col.test'), cell: (s) => (s.lastTestAt === null ? '' : formatMoment(s.lastTestAt)) },
    { id: 'connection', header: t('integrations.col.connection'), cell: (s) => (s.source === META ? connection(s.check) : '') },
    { id: 'stuck', header: t('integrations.col.stuck'), numeric: true, cell: (s) => s.stuck },
    { id: 'refused', header: t('integrations.col.refused'), numeric: true, cell: (s) => s.refused },
    { id: 'held', header: t('integrations.col.held'), numeric: true, cell: (s) => s.held },
    { id: 'reason', header: t('integrations.col.reason'), cell: (s) => s.lastRefusal ?? '' },
  ];
  const stateOf = (d: Delivery) => (d.processedAt === null ? t('integrations.state.waiting') : t(`integrations.state.${d.outcome ?? 'done'}`));
  const deliveryColumns: Column<Delivery>[] = [
    { id: 'received', header: t('integrations.col.received'), cell: (d) => formatMoment(d.receivedAt) },
    { id: 'source', header: t('integrations.col.source'), cell: (d) => sourceLabel(d.source) },
    { id: 'state', header: t('integrations.col.state'), cell: stateOf },
    { id: 'note', header: t('integrations.col.note'), cell: (d) => d.note ?? '' },
    { id: 'action', header: t('integrations.col.action'), cell: (d) => (d.processedAt !== null || !mayRetry ? '' : (
      <button type="button" className="kit-button" disabled={retry.isPending}
        aria-label={t('integrations.retry.label', { source: sourceLabel(d.source), when: formatMoment(d.receivedAt) })}
        onClick={() => { setSaid(null); retry.submit({ id: d.id }).then(() => { setSaid(t('integrations.retry.done')); statusLine.current?.focus(); }).catch(() => undefined); }}>
        {t('integrations.retry')}</button>
    )) },
  ];
  // not_retryable has its own words; any other refusal (forbidden, not found, a failed call) is the server's own message.
  const refusal = retry.error === null || retry.error === undefined ? null : retry.error instanceof ApiError
    ? (retry.error.envelope.code === 'not_retryable' ? t('integrations.err.not_retryable') : retry.error.message) : t('integrations.err.other');
  const checkRefusal = check.error === null || check.error === undefined ? null : check.error instanceof ApiError ? check.error.message : t('integrations.err.other');

  return (
    <>
      <h1>{t('integrations.title')}</h1>
      <p>{t('integrations.intro')}</p>
      <DataTable caption={t('integrations.title')} columns={sourceColumns} rowKey={(s) => s.source} empty={t('integrations.sources.empty')}
        list={{ items: sources.data?.sources ?? [], hasNextPage: false, fetchNextPage: () => undefined, isFetchingNextPage: false,
          isPending: sources.isPending, error: sources.error, refetch: () => void sources.refetch() }} />
      {mayManage ? (
        <section aria-labelledby="meta-title">
          <h2 id="meta-title">{t('integrations.meta.title')}</h2>
          <button type="button" className="kit-button" aria-disabled={check.isPending || undefined} onClick={() => {
            if (check.isPending) return;
            setAsked(null);
            check.submit({}).then(() => { setChecking(true); setAsked(t('integrations.check.asked')); }).catch(() => undefined);
          }}>{t('integrations.check')}</button>
          <div role="status">{checkRefusal ?? asked}</div>
          <Form schema={catchUpMetaLeads.input} defaultValues={{ formId: '' }} saved={t('integrations.catchup.asked')} repeats
            onSubmit={async (v) => { await catchUp.submit(v); }}>
            <TextField name="formId" label={t('integrations.catchup.form')} hint={t('integrations.catchup.hint')} autoComplete="off" inputMode="numeric" />
            <SubmitButton>{t('integrations.catchup')}</SubmitButton>
          </Form>
        </section>
      ) : null}
      <h2>{t('integrations.deliveries')}</h2>
      <ChoiceButtons label={t('integrations.filter')} value={status} onChange={setStatus}
        options={(['all', 'stuck', 'refused', 'held'] as const).map((v) => ({ value: v, label: t(`integrations.filter.${v}`) }))} />
      <div role="status" ref={statusLine} tabIndex={-1}>{refusal ?? said}</div>
      <DataTable caption={t('integrations.deliveries')} columns={deliveryColumns} rowKey={(d) => d.id} list={list} empty={t('integrations.deliveries.empty')} />
      {mayManage ? <StockPush /> : null}
    </>
  );
}
