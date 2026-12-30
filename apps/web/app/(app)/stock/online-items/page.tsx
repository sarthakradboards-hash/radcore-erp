'use client';
// Online store items (RAD-197, ADR-013 §5): each variant an online order has named, and the item it is. A SKU match is
// only proposed; a person takes it or picks another, so an order never guesses (RC-141). Under integrations:manage.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { listChannelItems, listItems, mapChannelItem } from '@radcore/lib-stock/contract';
import { useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { readFailure } from '../../../../lib/api/read-failure.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { PickedField } from '../../sales/picked-field.tsx';
import { STOCK_MESSAGES } from '../shared.tsx';

type Row = z.output<typeof listChannelItems.output>['items'][number];
const useItems = (query: string) => useApiSearch(listItems, query, { params: { filter: { active: true } } });

export default function OnlineItemsPage() {
  const me = useMe();
  const may = me.permissions.includes('integrations:manage');
  const mayPick = me.permissions.includes('items:read');
  const [problem, setProblem] = useState('');
  const q = useApiQuery(listChannelItems, {}, { enabled: may });
  const map = useApiMutation(mapChannelItem, { invalidates: [listChannelItems] });
  const [choosing, setChoosing] = useState<Row | null>(null);
  // A refusal is shown on the page, worded, never lost.
  const set = (id: string, itemId: string | null) => map.submit({ id, itemId }).then(() => { setProblem(''); later(t('stock.online.saved')); }, (e: unknown) => {
    const code = typeof e === 'object' && e !== null && 'code' in e ? String(e.code) : '';
    setProblem(STOCK_MESSAGES[code] ?? readFailure(e).words);
  });
  const columns: Column<Row>[] = [
    { id: 'title', header: t('stock.online.col.variant'), cell: (r) => r.title },
    { id: 'sku', header: t('stock.online.col.sku'), cell: (r) => r.sku ?? '' },
    { id: 'item', header: t('stock.online.col.item'), cell: (r) => (r.item === null ? t('stock.online.unmapped') : `${r.item.name} (${r.item.sku})`) },
    { id: 'actions', header: t('stock.online.col.actions'), cell: (r) => (
      <>
        {r.item === null && r.proposal !== null
          ? <button type="button" className="kit-button" onClick={() => void set(r.id, r.proposal?.id ?? null)}>{t('stock.online.take', { name: r.proposal.name })}</button> : null}
        {mayPick ? <button type="button" className="kit-button" onClick={() => setChoosing(r)}>{t('stock.online.choose')}</button> : null}
        {r.item === null ? null : <button type="button" className="kit-button" onClick={() => void set(r.id, null)}>{t('stock.online.unmap')}</button>}
      </>
    ) },
  ];
  if (!may) return <PageState title={t('stock.online.title')} action={<HomeLink />}><p>{t('stock.online.cannot')}</p></PageState>;
  return (
    <>
      <h1>{t('stock.online.title')}</h1>
      <p>{t('stock.online.intro')}</p>
      {problem === '' ? null : <p role="alert" className="admin-notice">{problem}</p>}
      <DataTable caption={t('stock.online.title')} columns={columns} rowKey={(r) => r.id} empty={t('stock.online.empty')} list={{
        items: q.data?.items ?? [], hasNextPage: false, fetchNextPage: () => undefined, isFetchingNextPage: false,
        isPending: q.isPending, error: q.error, refetch: () => void q.refetch(),
      }} />
      {choosing === null ? null : (
        <FormDialog onOpenChange={(open) => { if (!open) setChoosing(null); }} title={t('stock.online.chooseTitle', { name: choosing.title })}
          schema={mapChannelItem.input.omit({ id: true })} defaultValues={{ itemId: '' }} messages={STOCK_MESSAGES}
          cancel={t('stock.cancel')} action={t('stock.online.save')}
          onSubmit={async (v) => { await set(choosing.id, v.itemId); setChoosing(null); }}>
          <PickedField name="itemId" label={t('stock.online.item')} initial={null}
            useSearch={useItems} optionLabel={(i) => i.name} optionDetail={(i) => i.sku} />
        </FormDialog>
      )}
    </>
  );
}
