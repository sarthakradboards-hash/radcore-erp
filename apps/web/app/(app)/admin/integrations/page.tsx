'use client';
// Integrations (ADR-013, RAD-196): each outside source's status, and its deliveries, with a stuck one sent again. The
// server decides who may read and retry; no secret is ever shown or typed here, only whether one is set.
import { listIntegrationDeliveries, listIntegrationSources, retryIntegrationDelivery } from '@radcore/lib-platform/contract';
import { formatMoment, type Out } from '@radcore/lib-common';
import { getChannelStockStatus } from '@radcore/lib-stock/contract';
import { useRef, useState } from 'react';
import { ApiError } from '../../../../lib/api-client.ts';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { ChoiceButtons } from '../shared.tsx';

type Source = Out<typeof listIntegrationSources>['sources'][number];
type Delivery = Out<typeof listIntegrationDeliveries>['items'][number];
type Push = Out<typeof getChannelStockStatus>['failed'][number];
type Status = 'all' | 'stuck' | 'refused' | 'held';

/** A source's own words: the route its deliveries arrive on, named for the people who set it up. */
const sourceLabel = (source: string): string => source.includes('google') ? t('integrations.source.google') : source.includes('meta') ? t('integrations.source.meta')
    : source.includes('whatsapp') ? t('integrations.source.whatsapp') : source;
const moment = (at: string | null) => (at === null ? t('integrations.never') : formatMoment(at));

/** Without the read key the screen says so, rather than showing empty tables over two refusals. */
export default function IntegrationsPage() {
  return useMe().permissions.includes('integrations:read') ? <Integrations /> : <><h1>{t('integrations.title')}</h1><p>{t('integrations.noaccess')}</p></>;
}

/** The stock sent to the online store (RAD-199): when it last went, and the items whose last push failed. It asks only with the key
 * that reads it, so a person with the screen's read key alone sees nothing here. */
function StockPush() {
  const push = useApiQuery(getChannelStockStatus, {});
  const columns: Column<Push>[] = [
    { id: 'item', header: t('integrations.push.col.item'), cell: (f) => f.itemId },
    { id: 'error', header: t('integrations.push.col.error'), cell: (f) => f.error },
    { id: 'at', header: t('integrations.push.col.at'), cell: (f) => formatMoment(f.at) },
  ];
  return (
    <>
      <h2>{t('integrations.push.title')}</h2>
      <p>{t('integrations.push.last', { when: moment(push.data?.lastPushAt ?? null) })}</p>
      <DataTable caption={t('integrations.push.failed')} columns={columns} rowKey={(f) => f.itemId} empty={t('integrations.push.empty')}
        list={{ items: push.data?.failed ?? [], hasNextPage: false, fetchNextPage: () => undefined, isFetchingNextPage: false,
          isPending: push.isPending, error: push.error, refetch: () => void push.refetch() }} />
    </>
  );
}

function Integrations() {
  const sources = useApiQuery(listIntegrationSources, {});
  const [status, setStatus] = useState<Status>('all');
  const [source, setSource] = useState<string | undefined>();
  const list = useApiList(listIntegrationDeliveries, { filter: { ...(source === undefined ? {} : { source }), ...(status === 'all' ? {} : { status }) } });
  const retry = useApiMutation(retryIntegrationDelivery, { invalidates: [listIntegrationDeliveries, listIntegrationSources] });
  const [said, setSaid] = useState<string | null>(null);
  const statusLine = useRef<HTMLDivElement>(null);
  const mayRetry = useMe().permissions.includes('integrations:retry');
  const mayManage = useMe().permissions.includes('integrations:manage');

  const sourceColumns: Column<Source>[] = [
    { id: 'source', header: t('integrations.col.source'), cell: (s) => (
      <button type="button" className="kit-button" aria-pressed={source === s.source}
        onClick={() => setSource(source === s.source ? undefined : s.source)}>{sourceLabel(s.source)}</button>
    ) },
    { id: 'secret', header: t('integrations.col.secret'), cell: (s) => (s.secretSet === null ? t('integrations.secret.none')
      : s.secretSet ? t('integrations.secret.set') : t('integrations.secret.unset')) },
    { id: 'last', header: t('integrations.col.last'), cell: (s) => moment(s.lastDeliveryAt) },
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

  return (
    <>
      <h1>{t('integrations.title')}</h1>
      <p>{t('integrations.intro')}</p>
      <DataTable caption={t('integrations.title')} columns={sourceColumns} rowKey={(s) => s.source} empty={t('integrations.sources.empty')}
        list={{ items: sources.data?.sources ?? [], hasNextPage: false, fetchNextPage: () => undefined, isFetchingNextPage: false,
          isPending: sources.isPending, error: sources.error, refetch: () => void sources.refetch() }} />
      <h2>{t('integrations.deliveries')}</h2>
      <ChoiceButtons label={t('integrations.filter')} value={status} onChange={setStatus}
        options={(['all', 'stuck', 'refused', 'held'] as const).map((v) => ({ value: v, label: t(`integrations.filter.${v}`) }))} />
      <div role="status" ref={statusLine} tabIndex={-1}>{refusal ?? said}</div>
      <DataTable caption={t('integrations.deliveries')} columns={deliveryColumns} rowKey={(d) => d.id} list={list} empty={t('integrations.deliveries.empty')} />
      {mayManage ? <StockPush /> : null}
    </>
  );
}
