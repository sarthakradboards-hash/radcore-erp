'use client';
// Spare parts (RAD-190 on its own contracts, jobs:setup): a product type's parts, each a stock item with the models it
// fits (none ticked: every model of the type). Price and photo are the item's own (the default price list, its
// pictures), shown here and changed on the item's page.
import { HomeLink, PageState } from '../../../../../components/ui/page-state.tsx';
import { getServiceSetup, listServiceParts, putServicePart } from '@radcore/lib-service/contract';
import { getItem, listItems } from '@radcore/lib-stock/contract';
import Image from 'next/image';
import Link from 'next/link';
import { formatMoney } from '@radcore/lib-common';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { Menu } from '../../../../../components/ui/dialog/menu.tsx';
import { CheckboxField, CheckboxesField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery, useApiSearch } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../shared.tsx';
import { PickedField } from '../../../sales/picked-field.tsx';
import { WORKSHOP_MESSAGES, inUse, months, monthsField, wholeList } from '../shared.ts';

type Part = z.output<typeof listServiceParts.output>['parts'][number];
const partSchema = z.object({
  itemId: z.string().min(1, t('workshop.parts.item.hint')), warrantyMonths: monthsField, active: z.boolean(), fits: z.array(z.string()),
});
const useItems = (query: string) => useApiSearch(listItems, query, { params: { filter: { active: true } } });

/** The item's first picture, and where to change it and the price. */
function Photo({ itemId, name }: { itemId: string; name: string }) {
  const url = useApiQuery(getItem, { id: itemId }).data?.pictures[0]?.url ?? null;
  return (
    <figure>
      {url === null ? <p>{t('workshop.parts.photo.none')}</p>
        : <Image src={url} alt={t('workshop.parts.photo.alt', { name })} width={240} height={160} unoptimized />}
      <figcaption><Link href={`/admin/items/${itemId}`}>{t('workshop.parts.itemPage')}</Link></figcaption>
    </figure>
  );
}

export default function SparePartsPage() {
  // The item picker and the photo read items (items:read), so the page needs both keys.
  const { permissions } = useMe();
  const may = permissions.includes('jobs:setup') && permissions.includes('items:read');
  const setup = useApiQuery(getServiceSetup, {}, { enabled: may });
  const types = (setup.data?.types ?? []).filter((x) => x.active);
  const [picked, setPicked] = useState('');
  const typeId = picked !== '' ? picked : types[0]?.id ?? '';
  const q = useApiQuery(listServiceParts, { productTypeId: typeId }, { enabled: may && typeId !== '' });
  const save = useApiMutation(putServicePart, { invalidates: [listServiceParts] });
  const [editing, setEditing] = useState<Part | 'new' | null>(null);
  const models = (setup.data?.models ?? []).filter((m) => m.productTypeId === typeId);
  const modelName = (id: string) => models.find((m) => m.itemId === id)?.name ?? '';
  const columns: Column<Part>[] = [
    { id: 'name', header: t('workshop.col.name'), cell: (p) => p.name },
    { id: 'sku', header: t('workshop.col.sku'), cell: (p) => p.sku },
    { id: 'price', header: t('workshop.parts.price'), numeric: true, cell: (p) => (p.price === null ? t('workshop.parts.price.none') : formatMoney(p.price)) },
    { id: 'fits', header: t('workshop.parts.fits'), cell: (p) => (p.fits.length === 0 ? t('workshop.parts.fits.all') : p.fits.map(modelName).join(', ')) },
    { id: 'warranty', header: t('workshop.col.warranty'), cell: (p) => months(p.warrantyMonths) },
    { id: 'status', header: t('workshop.col.status'), cell: (p) => inUse(p.active) },
    { id: 'actions', header: t('admin.users.col.actions'), cell: (p) => (
      <Menu label={t('workshop.actionsFor', { name: p.name })} items={[{ label: t('workshop.edit'), onSelect: () => setEditing(p) }]} />
    ) },
  ];
  if (!may) return <PageState title={t('workshop.parts.title')} action={<HomeLink />}><p>{t('workshop.cannot')}</p></PageState>;
  return (
    <>
      <h1>{t('workshop.parts.title')}</h1>
      <p>{t('workshop.parts.intro')}</p>
      {!setup.isPending && types.length === 0 ? <p className="admin-notice">{t('workshop.parts.noTypes')}</p> : (
        <>
          <div className="admin-toolbar">
            <ChoiceButtons label={t('workshop.parts.type')} value={typeId} onChange={setPicked} options={types.map((x) => ({ value: x.id, label: x.name }))} />
            <button type="button" className="kit-button kit-button-primary" onClick={() => setEditing('new')}>{t('workshop.parts.add')}</button>
          </div>
          <DataTable caption={t('workshop.parts.title')} columns={columns} rowKey={(p) => p.itemId} empty={t('workshop.parts.empty')}
            list={wholeList(q, (d) => d.parts)} />
        </>
      )}
      <Dialog open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }}
        title={editing === null || editing === 'new' ? t('workshop.parts.add') : t('workshop.parts.edit', { name: editing.name })}>
        {editing === null ? null : (
          <Form schema={partSchema} saved={false} messages={WORKSHOP_MESSAGES}
            defaultValues={editing === 'new' ? { itemId: '', warrantyMonths: '0', active: true, fits: [] }
              : { itemId: editing.itemId, warrantyMonths: String(editing.warrantyMonths), active: editing.active, fits: editing.fits }}
            onSubmit={async (v) => {
              await save.submit({ ...v, productTypeId: typeId });
              setEditing(null);
              later(t('workshop.saved'));
            }}>
            {editing === 'new' ? (
              <PickedField name="itemId" label={t('workshop.parts.item')} hint={t('workshop.parts.item.hint')} initial={null}
                useSearch={useItems} optionLabel={(i) => i.name} optionDetail={(i) => i.sku} />
            ) : <Photo itemId={editing.itemId} name={editing.name} />}
            {models.length === 0 ? <p className="kit-field-hint">{t('workshop.parts.fits.noModels')}</p> : (
              <CheckboxesField name="fits" label={t('workshop.parts.fits')} hint={t('workshop.parts.fits.hint')}
                options={models.map((m) => ({ value: m.itemId, label: m.name }))} />
            )}
            <TextField name="warrantyMonths" label={t('workshop.models.warranty')} inputMode="numeric" autoComplete="off" />
            <CheckboxField name="active" label={t('workshop.inUse')} />
            <FormActions cancel={t('workshop.cancel')} submit={t(editing === 'new' ? 'workshop.add' : 'workshop.save')} />
          </Form>
        )}
      </Dialog>
    </>
  );
}
