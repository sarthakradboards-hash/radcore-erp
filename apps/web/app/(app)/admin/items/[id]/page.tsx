'use client';
// One item (RAD-99 on RAD-89's contracts): its details and pictures on the record layout (FormView), and for items:write editing it in a dialog and switching
// it off or back on (never deleted: ADR-005 §3). The SKU never changes: documents print and search by it. Pictures are
// short-lived links the item's own answer carries, shown inline (pictures.tsx adds and takes them off).
import { getItem, listItemCategories, listItems, listUnitsOfMeasure, updateItem } from '@radcore/lib-stock/contract';
import type { z } from 'zod';
import { isMasked } from '@radcore/lib-common';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { Pii } from '../../../../../components/ui/masked.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { askAgain, ConfirmDialog, MESSAGES } from '../../shared.tsx';
import { asPrice, asQuantity, asWritten } from '../../decimal.ts';
import { costField } from '../cost-field.ts';
import { editItemSchema, ItemFields } from '../item-fields.tsx';
import { History } from './history.tsx';
import { Pictures } from './pictures.tsx';
import { useState } from 'react';

export default function ItemPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useMe();
  const mayWrite = permissions.includes('items:write');
  const q = useApiQuery(getItem, { id });
  const categories = useApiQuery(listItemCategories, {}).data?.categories ?? [];
  const units = useApiQuery(listUnitsOfMeasure, {}).data?.units ?? [];
  const save = useApiMutation(updateItem, { invalidates: [getItem, listItems] });
  const [toggling, setToggling] = useState(false);
  const [editing, setEditing] = useState(false);
  // The server says how much stock is left; pressing Switch off again is the yes (RAD-278).
  const [asked, setAsked] = useState(false);
  const item = q.data;

  if (q.data === undefined && q.error !== null) return <Missing back={<p><Link href="/admin/items">{t('admin.items.back')}</Link></p>} text={t('admin.items.missing')} error={q.error} retry={q.refetch} />;
  if (item === undefined) return <p>{t('loading')}</p>;
  const unit = units.find((u) => u.code === item.unit);
  const cost = costField(permissions.includes('cost:read'), item.purchasePrice);

  return (
    <>
      <FormView
        actions={mayWrite ? <button type="button" className="kit-button kit-button-primary" onClick={() => setEditing(true)}>{t('admin.items.editButton')}</button> : null}
        more={mayWrite ? [{ label: t(item.active ? 'admin.locations.switchOff' : 'admin.locations.switchOn'), onSelect: () => setToggling(true) }] : []}
        badge={t(item.active ? 'admin.locations.active' : 'admin.locations.inactive')}
        status={null}
        title={item.name}
        fields={(
          <dl className="admin-facts" aria-label={t('admin.items.facts')}>
            <dt>{t('admin.items.sku')}</dt><dd>{item.sku}</dd>
            <dt>{t('admin.items.category')}</dt><dd>{categories.find((c) => c.id === item.categoryId)?.name ?? ''}</dd>
            <dt>{t('admin.items.unit')}</dt><dd>{unit === undefined ? item.unit : `${unit.name} (${unit.code})`}</dd>
            <dt>{t('admin.items.hsn')}</dt><dd>{item.hsn}</dd>
            <dt>{t('admin.items.barcode')}</dt><dd>{item.barcode ?? t('admin.items.none')}</dd>
            <dt>{t('admin.items.weightKg')}</dt><dd>{item.weightKg === null ? t('admin.items.none') : asWritten(item.weightKg)}</dd>
            <dt>{t('admin.items.purchasePrice')}</dt><dd><Pii value={item.purchasePrice === null ? t('admin.items.none') : isMasked(item.purchasePrice) ? item.purchasePrice : asPrice(item.purchasePrice)} /></dd>
            <dt>{t('admin.items.minQty')}</dt><dd>{item.minQty === null ? t('admin.items.none') : asQuantity(item.minQty)}</dd>
            <dt>{t('admin.items.tracking')}</dt>
            <dd>{t(item.hasChassis ? 'admin.items.tracking.chassis' : item.serialised ? 'admin.items.tracking.serial' : 'admin.items.tracking.none')}</dd>
            <dt>{t('admin.locations.col.status')}</dt><dd>{t(item.active ? 'admin.locations.active' : 'admin.locations.inactive')}</dd>
          </dl>
        )}
        tabsLabel={t('admin.items.facts')}
        tabs={[{ key: 'pictures', label: t('admin.items.pictures'), content: <Pictures item={item} mayWrite={mayWrite} changed={() => void q.refetch()} /> },
          ...(!item.serialised && permissions.includes('stock:read') ? [{ key: 'history', label: t('admin.items.history'), content: <History itemId={item.id} /> }] : [])]} />

      {editing ? (
        <FormDialog onOpenChange={setEditing} title={t('admin.items.edit')} schema={editItemSchema} messages={MESSAGES}
          // A price only when it's a box to edit; a masked one is the mask, for MaskedField, which the form never
          // sends, so the type the schema reads (a string) never sees it (cost-field.ts).
          defaultValues={{
            name: item.name, categoryId: item.categoryId, hsn: item.hsn, unit: item.unit, barcode: item.barcode ?? '', weightKg: item.weightKg === null ? '' : asWritten(item.weightKg),
            serialised: item.serialised, hasChassis: item.hasChassis, minQty: item.minQty === null ? '' : asWritten(item.minQty), ...cost.defaults,
          } as unknown as z.input<typeof editItemSchema>}
          cancel={t('admin.cancel')} action={t('admin.items.save')}
          onSubmit={async (v) => { await save.submit({ id: item.id, ...v }); setEditing(false); later(t('admin.items.saved')); }}>
          <ItemFields categories={categories} units={units} withSku={false} cost={cost.cost} />
        </FormDialog>
      ) : null}
      <ConfirmDialog open={toggling} onOpenChange={(open) => { setToggling(open); setAsked(false); }}
        title={t(item.active ? 'admin.items.switchOff.title' : 'admin.items.switchOn.title', { sku: item.sku })}
        body={t(item.active ? 'admin.items.switchOff.body' : 'admin.items.switchOn.body')}
        action={t(item.active ? 'admin.locations.switchOff' : 'admin.locations.switchOn')}
        done={t(item.active ? 'admin.items.switchedOff' : 'admin.items.switchedOn', { sku: item.sku })}
        onConfirm={async () => { await save.submit({ id: item.id, active: !item.active, confirmStock: asked }).catch(askAgain(setAsked)); }} />
    </>
  );
}
