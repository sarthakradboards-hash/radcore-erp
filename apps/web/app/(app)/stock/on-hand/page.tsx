'use client';
// Stock on hand (RAD-144 on #394's listStockOnHand): a row per item and place holding any, by SKU then place, a page at a time.
// A position's value is kept by item and place, not by batch (ADR-006 §4a), so each row shows its value once and its batches'
// quantities; the value is cost(), masked without cost:read. Filtered by place and by an item's SKU or name, as the server does.
import { dec } from '@radcore/lib-common';
import { listLocations, listStockOnHand, requalifyStockTransfer } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { SearchBox } from '../../../../components/ui/form/search-box.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asWritten } from '../../admin/decimal.ts';
import { usePlaces, Value } from '../shared.tsx';

type Row = z.output<typeof listStockOnHand.output>['items'][number];
const columns: Column<Row>[] = [
  { id: 'item', header: t('stock.line.item'), cell: (r) => `${r.name} (${r.sku})` },
  { id: 'place', header: t('stock.place'), cell: (r) => r.locationName },
  { id: 'qty', header: t('stock.onHand.qty'), numeric: true, cell: (r) => `${asWritten(r.qty)} ${r.unit}${dec(r.held).gt(0)
    ? ` · ${t('stock.onHand.held', { held: asWritten(r.held), free: asWritten(dec(r.qty).minus(r.held).toString()) })}` : ''}` },
  { id: 'batches', header: t('stock.line.batch'), cell: (r) => r.batches.map((b) => `${b.batchNo ?? t('stock.batch.none')} (${asWritten(b.qty)})`).join(', ') },
  { id: 'value', header: t('stock.line.value'), numeric: true, cell: (r) => <Value x={r.value} /> },
];

export default function StockOnHandPage() {
  const [place, setPlace] = useState('');
  const [search, setSearch] = useState('');
  const places = usePlaces(place);
  // What sits in a rejects place goes back to sale only by re-inspection, which is QC's (RAD-278).
  const mayReinspect = useMe().permissions.includes(requalifyStockTransfer.perm!);
  const rejects = new Set(useApiList(listLocations, { filter: { status: 'active', kind: 'rejected' } }, { limit: 200, enabled: mayReinspect }).items.map((l) => l.id));
  const reinspect: Column<Row> = { id: 'reinspect', header: t('stock.reinspect.title'), cell: (r) => (!rejects.has(r.locationId) ? ''
    : <Link href={`/stock/transfers/new?reinspect=${r.locationId}&item=${r.itemId}`}>{t('stock.reinspect.title')}<span className="visually-hidden"> {r.name}, {r.locationName}</span></Link>) };
  const list = useApiList(listStockOnHand, { filter: { ...(place === '' ? {} : { locationId: place }), ...(search === '' ? {} : { search }) } });
  return (
    <>
      <h1>{t('stock.onHand.title')}</h1>
      <p>{t('stock.onHand.intro')}</p>
      <div className="admin-toolbar">
        <label className="kit-field">
          <span>{t('stock.place')}</span>
          <select className="kit-select" value={place} onChange={(e) => setPlace(e.currentTarget.value)}>
            <option value="">{t('stock.onHand.everyPlace')}</option>
            {places.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        </label>
        <SearchBox label={t('stock.onHand.search')} action={t('stock.show')} onSearch={setSearch} />
      </div>
      <DataTable caption={t('stock.onHand.title')} columns={mayReinspect ? [...columns, reinspect] : columns} rowKey={(r) => `${r.itemId}:${r.locationId}`} list={list} empty={t('stock.onHand.empty')} />
    </>
  );
}
