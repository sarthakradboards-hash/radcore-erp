'use client';
// Workshop setup (RAD-190 on its own contracts, jobs:setup): product types, each with its checklist, and the models the
// workshop takes in. A checklist is typed one item per line and saved whole; the server holds the limits too.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { createProductType, getServiceSetup, putChecklist, putServiceModel, updateProductType } from '@radcore/lib-service/contract';
import { listItems } from '@radcore/lib-stock/contract';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../components/ui/dialog/form-dialog.tsx';
import { Menu } from '../../../../components/ui/dialog/menu.tsx';
import { CheckboxField, SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { PickedField } from '../../sales/picked-field.tsx';
import { WORKSHOP_MESSAGES, inUse, months, monthsField, wholeList } from './shared.ts';

type Setup = z.output<typeof getServiceSetup.output>;
type Type = Setup['types'][number];
type Model = Setup['models'][number];

// A type that has a checklist keeps one: the server takes 1 to 40 lines, so an emptied box is refused here, not "saved".
const typeSchema = (hasChecklist: boolean) => z.object({
  name: createProductType.input.shape.name,
  active: z.boolean(),
  checklist: z.string().transform((s) => s.split('\n').map((l) => l.trim()).filter((l) => l !== ''))
    .pipe(z.array(z.string().max(60, t('workshop.types.checklist.tooLong'))).min(hasChecklist ? 1 : 0, t('workshop.types.checklist.required'))
      .max(40, t('workshop.types.checklist.tooMany'))),
});
const modelSchema = z.object({ itemId: z.string().min(1, t('workshop.models.item.needed')), productTypeId: z.string(), warrantyMonths: monthsField });
const useItems = (query: string) => useApiSearch(listItems, query, { params: { filter: { active: true } } });

export default function WorkshopSetupPage() {
  // The model picker reads items (items:read), so the page needs both keys.
  const { permissions } = useMe();
  const may = permissions.includes('jobs:setup') && permissions.includes('items:read');
  const q = useApiQuery(getServiceSetup, {}, { enabled: may });
  const refresh = { invalidates: [getServiceSetup] };
  const create = useApiMutation(createProductType, refresh);
  const update = useApiMutation(updateProductType, refresh);
  const checklist = useApiMutation(putChecklist, refresh);
  const model = useApiMutation(putServiceModel, refresh);
  const [type, setType] = useState<Type | 'new' | null>(null);
  const [editModel, setEditModel] = useState<Model | 'new' | null>(null);
  const types = q.data?.types ?? [];
  const typeName = (id: string | null) => (id === null ? t('workshop.models.type.none') : types.find((x) => x.id === id)?.name ?? '');
  const typeColumns: Column<Type>[] = [
    { id: 'name', header: t('workshop.col.name'), cell: (x) => x.name },
    { id: 'checklist', header: t('workshop.types.checklist'), cell: (x) => t('workshop.types.checklist.count', { n: String(x.checklist.length) }) },
    { id: 'status', header: t('workshop.col.status'), cell: (x) => inUse(x.active) },
    { id: 'actions', header: t('admin.users.col.actions'), cell: (x) => (
      <Menu label={t('workshop.actionsFor', { name: x.name })} items={[{ label: t('workshop.edit'), onSelect: () => setType(x) }]} />
    ) },
  ];
  const modelColumns: Column<Model>[] = [
    { id: 'name', header: t('workshop.col.name'), cell: (m) => m.name },
    { id: 'sku', header: t('workshop.col.sku'), cell: (m) => m.sku },
    { id: 'type', header: t('workshop.col.type'), cell: (m) => typeName(m.productTypeId) },
    { id: 'warranty', header: t('workshop.col.warranty'), cell: (m) => months(m.warrantyMonths) },
    { id: 'actions', header: t('admin.users.col.actions'), cell: (m) => (
      <Menu label={t('workshop.actionsFor', { name: m.name })} items={[{ label: t('workshop.edit'), onSelect: () => setEditModel(m) }]} />
    ) },
  ];
  if (!may) return <PageState title={t('workshop.setup.title')} action={<HomeLink />}><p>{t('workshop.cannot')}</p></PageState>;
  // Active types, and the edited model's own type even if switched off, so the box shows what the form holds.
  const typeOptions = (own: string | null) => [{ value: '', label: t('workshop.models.type.none') },
    ...types.filter((x) => x.active || x.id === own).map((x) => ({ value: x.id, label: x.active ? x.name : t('workshop.types.switchedOff', { name: x.name }) }))];
  return (
    <>
      <h1>{t('workshop.setup.title')}</h1>
      <p>{t('workshop.setup.intro')}</p>
      <h2>{t('workshop.types.title')}</h2>
      <button type="button" className="kit-button" onClick={() => setType('new')}>{t('workshop.types.add')}</button>
      <DataTable caption={t('workshop.types.title')} columns={typeColumns} rowKey={(x) => x.id} empty={t('workshop.types.empty')}
        list={wholeList(q, (s) => s.types)} />
      <h2>{t('workshop.models.title')}</h2>
      <button type="button" className="kit-button" onClick={() => setEditModel('new')}>{t('workshop.models.add')}</button>
      <DataTable caption={t('workshop.models.title')} columns={modelColumns} rowKey={(m) => m.itemId} empty={t('workshop.models.empty')}
        list={wholeList(q, (s) => s.models)} />
      <Dialog open={type !== null} onOpenChange={(o) => { if (!o) setType(null); }} title={t(type === 'new' ? 'workshop.types.add' : 'workshop.types.edit')}>
        {type === null ? null : (
          <Form schema={typeSchema(type !== 'new' && type.checklist.length > 0)} saved={false} messages={WORKSHOP_MESSAGES}
            defaultValues={type === 'new' ? { name: '', active: true, checklist: '' } : { name: type.name, active: type.active, checklist: type.checklist.join('\n') }}
            onSubmit={async ({ name, active, checklist: items }) => {
              const id = type === 'new' ? (await create.submit({ name })).id : type.id;
              if (type !== 'new') await update.submit({ id, name, active });
              if (items.length > 0) await checklist.submit({ id, items });
              setType(null);
              later(t('workshop.saved'));
            }}>
            <TextField name="name" label={t('workshop.col.name')} autoComplete="off" />
            {type === 'new' ? null : <CheckboxField name="active" label={t('workshop.inUse')} />}
            <TextAreaField name="checklist" label={t('workshop.types.checklist')} hint={t('workshop.types.checklist.hint')} rows={8} />
            <FormActions cancel={t('workshop.cancel')} submit={t(type === 'new' ? 'workshop.add' : 'workshop.save')} />
          </Form>
        )}
      </Dialog>
      <Dialog open={editModel !== null} onOpenChange={(o) => { if (!o) setEditModel(null); }}
        title={editModel === null || editModel === 'new' ? t('workshop.models.add') : t('workshop.models.edit', { name: editModel.name })}>
        {editModel === null ? null : (
          <Form schema={modelSchema} saved={false} messages={WORKSHOP_MESSAGES}
            defaultValues={editModel === 'new' ? { itemId: '', productTypeId: '', warrantyMonths: '12' }
              : { itemId: editModel.itemId, productTypeId: editModel.productTypeId ?? '', warrantyMonths: String(editModel.warrantyMonths) }}
            onSubmit={async ({ itemId, productTypeId, warrantyMonths }) => {
              await model.submit({ itemId, productTypeId: productTypeId === '' ? null : productTypeId, warrantyMonths });
              setEditModel(null);
              later(t('workshop.saved'));
            }}>
            {editModel === 'new' ? (
              <PickedField name="itemId" label={t('workshop.models.item')} hint={t('workshop.models.item.hint')} initial={null}
                useSearch={useItems} optionLabel={(i) => i.name} optionDetail={(i) => i.sku} />
            ) : null}
            <SelectField name="productTypeId" label={t('workshop.col.type')} options={typeOptions(editModel === 'new' ? null : editModel.productTypeId)} />
            <TextField name="warrantyMonths" label={t('workshop.models.warranty')} hint={t('workshop.models.warranty.hint')} inputMode="numeric" autoComplete="off" />
            <FormActions cancel={t('workshop.cancel')} submit={t(editModel === 'new' ? 'workshop.add' : 'workshop.save')} />
          </Form>
        )}
      </Dialog>
    </>
  );
}
