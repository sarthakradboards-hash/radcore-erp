'use client';
// Import shipments (RAD-278, D-001), newest first.
import { formatDate } from '@radcore/lib-common';
import { listImportShipments } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { PageHead } from '../../../../components/ui/page/page-head.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';

type Row = z.output<typeof listImportShipments.output>['items'][number];
const columns: Column<Row>[] = [
  { id: 'reference', header: t('purchases.shipment.reference'), cell: (r) => <Link href={`/purchases/shipments/${r.id}`}>{r.reference}</Link> },
  { id: 'date', header: t('purchases.col.date'), cell: (r) => formatDate(r.businessDate) },
];

export default function ShipmentsPage() {
  const { permissions } = useMe();
  const may = permissions.includes('bills:write') && permissions.includes('cost:read');
  const list = useApiList(listImportShipments, { filter: {} });
  const add = may ? <Link className="kit-button kit-button-primary" href="/purchases/shipments/new">{t('purchases.shipment.new')}</Link> : null;
  return (
    <>
      <PageHead title={t('purchases.shipments.title')} intro={t('purchases.shipments.intro')} actions={add} />
      <DataTable main caption={t('purchases.shipments.title')} columns={columns} rowKey={(r) => r.id} list={list}
        empty={t('purchases.shipments.empty')} action={add} />
    </>
  );
}
