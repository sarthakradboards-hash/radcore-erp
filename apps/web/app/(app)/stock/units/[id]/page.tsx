'use client';
// One serialised unit (RAD-144 on #394's getStockUnit): whose it is, where, in what condition, and its trail, oldest first. Each
// event names the document that moved it, linked where the screens have a page for that document.
import { formatDate } from '@radcore/lib-common';
import { getStockUnit } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { PageHead } from '../../../../../components/ui/page/page-head.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { Table } from '../../../../../components/ui/table/table.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { UnitService } from './service.tsx';

/** A document's page, by the table the trail names; a document without one shows its kind alone. */
const PAGES: Partial<Record<string, string>> = {
  goods_receipts: '/purchases/receipts', deliveries: '/sales/deliveries', delivery_returns: '/sales/delivery-returns',
  invoices: '/sales/invoices', stock_transfers: '/stock/transfers', stock_adjustments: '/stock/adjustments', stock_counts: '/stock/counts',
  job_work_challans: '/stock/job-work', job_work_receipts: '/stock/job-work/receipts', sales_orders: '/sales/orders',
  credit_notes: '/sales/credit-notes', purchase_bills: '/purchases/bills', supplier_returns: '/purchases/returns',
};

export default function StockUnitPage() {
  const { id } = useParams<{ id: string }>();
  const q = useApiQuery(getStockUnit, { id });
  const u = q.data;
  const back = <p><Link href="/stock/units">{t('stock.units.back')}</Link></p>;
  if (q.error !== null) return <Missing back={back} text={t('stock.units.missing')} retry={q.refetch} />;
  if (u === undefined) return <p>{t('loading')}</p>;
  return (
    <>
      <PageHead title={t('stock.units.unit', { serial: u.serialNo })} />
      <section className="kit-card">
      <dl className="admin-facts" aria-label={t('stock.facts')}>
        <dt>{t('stock.line.item')}</dt><dd>{u.name} ({u.sku})</dd>
        <dt>{t('stock.units.chassis')}</dt><dd>{u.chassisNo ?? t('stock.units.noChassis')}</dd>
        <dt>{t('stock.units.ownership')}</dt><dd>{t(`stock.units.ownership.${u.ownership}`)}</dd>
        <dt>{t('stock.place')}</dt><dd>{u.locationName ?? t('stock.units.nowhere')}</dd>
        <dt>{t('stock.units.condition')}</dt><dd>{t(`stock.adjustment.condition.${u.condition}`)}</dd>
        <dt>{t('stock.line.batch')}</dt><dd>{u.batchNo ?? t('stock.batch.none')}</dd>
        {u.promised ? <><dt>{t('stock.units.promised')}</dt><dd>{t('stock.units.promised.yes')}</dd></> : null}
      </dl>
      </section>
      <UnitService id={id} />
      <Table caption={t('stock.units.trail')} rows={u.events} rowKey={(e) => e.id} columns={[
        { header: t('stock.col.date'), cell: (e) => formatDate(e.businessDate) },
        { header: t('stock.units.event'), cell: (e) => t(`stock.units.event.${e.kind}`) },
        { header: t('stock.place'), cell: (e) => e.locationName ?? '' },
        { header: t('stock.units.condition'), cell: (e) => (e.condition === null ? '' : t(`stock.adjustment.condition.${e.condition}`)) },
        { header: t('stock.units.document'), cell: (e) => {
          const page = PAGES[e.source.table];
          return page === undefined ? '' : <Link href={`${page}/${e.source.id}`}>{t('stock.units.openDocument')}</Link>;
        } },
      ]} />
    </>
  );
}
