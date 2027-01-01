'use client';
// Stock on hand (RAD-144 on #394's listStockOnHand): a row per item and place holding any, by SKU then place, a page at a time.
// A position's value is kept by item and place, not by batch (ADR-006 §4a), so each row shows its value once and its batches'
// quantities; the value is cost(), masked without cost:read. Filtered by place and by an item's SKU or name, as the server does.
import { dec } from '@radcore/lib-common';
import { listBelowMinimum } from '@radcore/lib-stock/contract';
import { listLocations, listStockOnHand, requalifyStockTransfer } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type ReactNode } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { SearchBox } from '../../../../components/ui/form/search-box.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asWritten } from '../../admin/decimal.ts';
import { ChoiceSelect } from '../../admin/shared.tsx';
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

const shortColumns: Column<z.output<typeof listBelowMinimum.output>['items'][number]>[] = [
  { id: 'item', header: t('stock.line.item'), cell: (r) => <Link href={`/admin/items/${r.itemId}`}>{r.name} ({r.sku})</Link> },
  { id: 'qty', header: t('stock.onHand.qty'), numeric: true, cell: (r) => `${asWritten(r.qty)} ${r.unit}` },
  { id: 'min', header: t('stock.onHand.min'), numeric: true, cell: (r) => asWritten(r.minQty) },
];

/** The items short of their minimum (D-033): one row per item, as an item with none on hand has no place to show. */
function BelowMinimum({ tools }: { tools: ReactNode }) {
  const [search, setSearch] = useState('');
  const list = useApiList(listBelowMinimum, { filter: search === '' ? {} : { search } });
  return (
    <DataTable main caption={t('stock.onHand.below')} columns={shortColumns} rowKey={(r) => r.itemId} list={list} empty={t('stock.onHand.noneBelow')}
      filtersOn tools={<><SearchBox compact label={t('stock.onHand.search')} action={t('stock.show')} onSearch={setSearch} />{tools}</>} />
  );
}

export default function StockOnHandPage() {
  return <Suspense fallback={<p>{t('loading')}</p>}><OnHand /></Suspense>;
}

function OnHand() {
  // Home's tile lands on the short items (?below=1).
  const [below, setBelow] = useState(useSearchParams().get('below') === '1');
  const toggle = (
    <div className="kit-field kit-check">
      <span className="kit-check-row">
        <input id="below-minimum" type="checkbox" checked={below} onChange={(e) => setBelow(e.currentTarget.checked)} />
        <label htmlFor="below-minimum">{t('stock.onHand.below')}</label>
      </span>
    </div>
  );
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
      {below ? <BelowMinimum tools={toggle} /> : <DataTable main caption={t('stock.onHand.title')} columns={mayReinspect ? [...columns, reinspect] : columns} rowKey={(r) => `${r.itemId}:${r.locationId}`}
        list={list} empty={t('stock.onHand.empty')} filtersOn={place !== ''} tools={<>
          <SearchBox compact label={t('stock.onHand.search')} action={t('stock.show')} onSearch={setSearch} />
          <ChoiceSelect label={t('stock.place')} value={place} onChange={setPlace} options={[{ value: '', label: t('stock.onHand.everyPlace') }, ...places]} />
          {toggle}
        </>} />}
    </>
  );
}
