'use client';
// One serialised unit (RAD-144 on #394's getStockUnit): whose it is, where, in what condition, and its trail, oldest first. Each
// event names the document that moved it, linked where the screens have a page for that document.
import { formatDate } from '@radcore/lib-common';
import { getServiceUnit } from '@radcore/lib-service/contract';
import { getStockUnit } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import type { ReactNode } from 'react';
import { PageHead } from '../../../../../components/ui/page/page-head.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { Table } from '../../../../../components/ui/table/table.tsx';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { UnitService, whole } from './service.tsx';
import './unit.css';

/** A document's page, by the table the trail names; a document without one shows its kind alone. */
const PAGES: Partial<Record<string, string>> = {
  goods_receipts: '/purchases/receipts', deliveries: '/sales/deliveries', delivery_returns: '/sales/delivery-returns',
  invoices: '/sales/invoices', stock_transfers: '/stock/transfers', stock_adjustments: '/stock/adjustments', stock_counts: '/stock/counts',
  job_work_challans: '/stock/job-work', job_work_receipts: '/stock/job-work/receipts', sales_orders: '/sales/orders',
  credit_notes: '/sales/credit-notes', purchase_bills: '/purchases/bills', supplier_returns: '/purchases/returns',
};
/** Sales documents: linked only for a reader who may open them, so never a dead end. */
const SALES = new Set(['deliveries', 'delivery_returns', 'invoices', 'sales_orders', 'credit_notes']);

/** A phone's rows have no column heads, so each of these values carries its own name for a screen reader. */
const named = (name: string, value: ReactNode) => (value === '' ? '' : <><span className="unit-label">{name}: </span>{value}</>);

export default function StockUnitPage() {
  const { id } = useParams<{ id: string }>();
  const q = useApiQuery(getStockUnit, { id });
  const u = q.data;
  // The same read the section below makes, for the badges beside the title.
  const service = useApiQuery(getServiceUnit, { id }).data;
  useCrumb(u?.serialNo);
  const { permissions } = useMe();
  // Without the right, or when the sale is one the reader may not see, the trail says what happened and no more. The
  // session doesn't say whether a person's sales are all or their own, so on a returned unit everyone with the right
  // gets the link: for one limited to their own it may end in a refusal, which names nobody.
  const maySales = permissions.includes('sales:read') && service?.sale?.hidden !== true;
  const back = <p><Link href="/stock/units">{t('stock.units.back')}</Link></p>;
  if (q.error !== null) return <Missing back={back} text={t('stock.units.missing')} error={q.error} retry={q.refetch} />;
  if (u === undefined) return <p>{t('loading')}</p>;
  return (
    <>
      <PageHead title={t('stock.units.unit', { serial: u.serialNo })} badge={<>
        {service?.sale ? <span className="kit-badge" data-tone="info">{t('stock.units.badge.sold')}</span>
          : u.ownership === 'ours' && u.locationName !== null ? <span className="kit-badge" data-tone="ok">{t('stock.units.badge.inStock')}</span> : null}
        {!service?.sale || service.warranty.status === 'none' ? null : (
          <span className="kit-badge" data-tone={service.warranty.status === 'warranty' ? 'ok' : 'warn'}>{t(`jobs.warranty.${service.warranty.status}`)}</span>
        )}
      </>} />
      <UnitService id={id} facts={
        <section className="kit-card" aria-labelledby="unit-facts">
          <h2 id="unit-facts" className="kit-card-title">{t('stock.units.this')}</h2>
          <dl className="unit-facts" aria-label={t('stock.facts')}>
            {([
              [t('stock.line.item'), `${u.name} (${u.sku})`],
              [t('stock.units.chassis'), u.chassisNo ?? t('stock.units.noChassis')],
              [t('stock.units.ownership'), t(`stock.units.ownership.${u.ownership}`)],
              [t('stock.place'), u.locationName ?? t('stock.units.nowhere')],
              [t('stock.units.condition'), t(`stock.adjustment.condition.${u.condition}`)],
              [t('stock.line.batch'), u.batchNo ?? t('stock.batch.none')],
              ...(u.promised ? [[t('stock.units.promised'), t('stock.units.promised.yes')]] : []),
            ] as [string, string][]).map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}
          </dl>
        </section>
      } />
      <div className="unit-rows unit-trail">
        <Table caption={<>{t('stock.units.trail')} <small>{t('stock.units.trail.order')}</small></>} rows={u.events} rowKey={(e) => e.id} columns={[
          { header: t('stock.col.date'), cell: (e) => whole(formatDate(e.businessDate)) },
          { header: t('stock.units.event'), cell: (e) => t(`stock.units.event.${e.kind}`) },
          { header: t('stock.place'), cell: (e) => named(t('stock.place'), e.locationName ?? '') },
          { header: t('stock.units.condition'), cell: (e) => named(t('stock.units.condition'), e.condition === null ? '' : t(`stock.adjustment.condition.${e.condition}`)) },
          { header: t('stock.units.document'), cell: (e) => {
            const page = PAGES[e.source.table];
            return named(t('stock.units.document'), page === undefined || (SALES.has(e.source.table) && !maySales) ? '' : <Link href={`${page}/${e.source.id}`}>{t('stock.units.openDocument')}</Link>);
          } },
        ]} />
      </div>
    </>
  );
}
