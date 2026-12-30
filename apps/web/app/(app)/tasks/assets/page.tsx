'use client';
// Assets and maintenance (RAD-210): the register, and each asset's maintenance plans. Setting a plan makes its first visit;
// ticking a visit done in My work makes the next, counted from that day. This page only reads and saves: it never makes a visit.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { addAsset, addPlan, changeAsset, listAssetPeople, listAssets, listPlans, setPlanActive, UNITS } from '@radcore/lib-ops/contract';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { CloseButton, Dialog } from '../../../../components/ui/dialog/dialog.tsx';
import { Menu } from '../../../../components/ui/dialog/menu.tsx';
import { SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { ApiError } from '../../../../lib/api-client.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';

type Asset = z.output<typeof listAssets.output>['items'][number];
type Plan = z.output<typeof listPlans.output>['items'][number];

/** An empty box is "none"; anything else must be what the server takes. */
const optional = <S extends z.ZodType>(s: S) => z.union([z.literal(''), s]);
const assetForm = z.object({
  name: z.string().trim().min(1, t('ops.assets.name.enter')).max(100),
  serial: z.string().trim().max(60), place: z.string().trim().max(120),
  boughtOn: optional(z.iso.date()), value: optional(z.string().regex(/^\d{1,16}(\.\d{1,2})?$/, t('ops.assets.value.bad'))), holder: z.string(),
});
type AssetForm = z.input<typeof assetForm>;
const blank = (v: string) => (v === '' ? null : v);
const asForm = (a?: Asset): AssetForm => ({ name: a?.name ?? '', serial: a?.serial ?? '', place: a?.place ?? '', boughtOn: a?.boughtOn ?? '',
  value: a?.value ?? '', holder: a?.holder ?? '' });
const planForm = z.object({
  title: z.string().trim().min(1, t('ops.plans.title.enter')).max(90),
  every: z.string().regex(/^[1-9]\d{0,2}$/, t('ops.plans.every.bad')), unit: z.enum(UNITS), assignee: z.string().min(1, t('ops.routines.person.pick')),
  startsOn: z.iso.date(),
});
const every = (p: Pick<Plan, 'every' | 'unit'>) => t(`ops.unit.${p.unit}` as 'ops.unit.days', { n: String(p.every) });

function Plans({ asset, people }: { asset: Asset; people: { id: string; displayName: string }[] }) {
  const q = useApiQuery(listPlans, { id: asset.id });
  const refresh = { invalidates: [listPlans] };
  const create = useApiMutation(addPlan, refresh);
  const toggle = useApiMutation(setPlanActive, refresh);
  const [problem, setProblem] = useState('');
  // A new key remounts the add form empty after a plan is saved, so a second press can't add the same plan again.
  const [fresh, setFresh] = useState(0);
  const columns: Column<Plan>[] = [
    { id: 'title', header: t('ops.col.task'), cell: (r) => r.title },
    { id: 'every', header: t('ops.plans.col.every'), cell: (r) => every(r) },
    { id: 'who', header: t('ops.routines.col.person'), cell: (r) => r.assigneeName ?? t('ops.routines.nobody') },
    { id: 'next', header: t('ops.plans.col.next'), cell: (r) => (r.nextDue === null ? t('ops.noDate') : formatDate(r.nextDue)) },
    { id: 'status', header: t('ops.col.status'), cell: (r) => (!asset.active ? t('ops.assets.retiredStatus') : !r.active ? t('ops.routines.paused') : r.overdue ? <strong>{t('ops.overdue')}</strong> : t('ops.onTime')) },
    { id: 'actions', header: t('ops.col.actions'), cell: (r) => asset.active && (
      <button type="button" className="kit-button" aria-label={t(r.active ? 'ops.plans.pauseFor' : 'ops.plans.resumeFor', { title: r.title })}
        onClick={() => {
          setProblem('');
          toggle.submit({ id: r.id, active: !r.active }).then(() => later(t(r.active ? 'ops.plans.paused' : 'ops.plans.resumed', { title: r.title })),
            (e: unknown) => setProblem(!(e instanceof ApiError) ? t('error.offline') : e.code === 'asset_off' ? t('ops.err.asset_off') : e.message));
        }}>
        {t(r.active ? 'ops.routines.pause' : 'ops.routines.resume')}</button>
    ) },
  ];
  return (
    <>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      <DataTable caption={t('ops.plans.caption', { name: asset.name })} columns={columns} rowKey={(r) => r.id} empty={t('ops.plans.empty')} list={wholeList(q, (d) => d.items)} />
      {asset.active ? (
        <Form key={fresh} schema={planForm} saved={t('ops.plans.added')} messages={{ unknown_person: t('ops.err.unknown_person'), asset_off: t('ops.err.asset_off') }}
          defaultValues={{ title: '', every: '1', unit: 'months', assignee: '', startsOn: indiaDate(new Date()) }}
          onSubmit={async (v) => { await create.submit({ id: asset.id, title: v.title, every: Number(v.every), unit: v.unit, assignee: v.assignee, startsOn: v.startsOn }); setFresh((n) => n + 1); }}>
          <h3>{t('ops.plans.add')}</h3>
          <TextField name="title" label={t('ops.plans.title.label')} autoComplete="off" />
          <TextField name="every" label={t('ops.plans.every')} inputMode="numeric" />
          <SelectField name="unit" label={t('ops.plans.unit')} options={UNITS.map((u) => ({ value: u, label: t(`ops.unit.${u}.name` as 'ops.unit.days.name') }))} />
          <SelectField name="assignee" label={t('ops.routines.person')} placeholder={t('ops.routines.person.pick')}
            options={people.map((p) => ({ value: p.id, label: p.displayName }))} />
          <TextField name="startsOn" label={t('ops.plans.first')} type="date" />
          <div className="kit-actions"><SubmitButton>{t('ops.plans.save')}</SubmitButton></div>
        </Form>
      ) : <p>{t('ops.plans.retired')}</p>}
    </>
  );
}

export default function AssetsPage() {
  const maySetUp = useMe().permissions.includes('assets:setup');
  const q = useApiQuery(listAssets, {}, { enabled: maySetUp });
  const people = useApiQuery(listAssetPeople, {}, { enabled: maySetUp }).data?.items ?? [];
  const refresh = { invalidates: [listAssets] };
  const create = useApiMutation(addAsset, refresh);
  const change = useApiMutation(changeAsset, refresh);
  const [editing, setEditing] = useState<Asset | 'new' | null>(null);
  const [planning, setPlanning] = useState<Asset | null>(null);
  const [problem, setProblem] = useState('');
  const fields = (v: z.output<typeof assetForm>) => ({ name: v.name, serial: blank(v.serial), place: blank(v.place), boughtOn: blank(v.boughtOn),
    value: blank(v.value) as Asset['value'], holder: blank(v.holder) });
  const retire = (a: Asset) => {
    setProblem('');
    change.submit({ id: a.id, name: a.name, serial: a.serial, place: a.place, boughtOn: a.boughtOn, value: a.value, holder: a.holder, active: !a.active })
      .then(() => later(t(a.active ? 'ops.assets.retired' : 'ops.assets.restored', { name: a.name })),
        (e: unknown) => setProblem(e instanceof ApiError ? e.message : t('error.offline')));
  };
  const columns: Column<Asset>[] = [
    { id: 'name', header: t('ops.assets.col.name'), cell: (r) => r.name },
    { id: 'serial', header: t('ops.assets.col.serial'), cell: (r) => r.serial ?? '' },
    { id: 'place', header: t('ops.assets.col.place'), cell: (r) => r.place ?? '' },
    { id: 'holder', header: t('ops.assets.col.holder'), cell: (r) => r.holderName ?? '' },
    { id: 'bought', header: t('ops.assets.col.bought'), cell: (r) => (r.boughtOn === null ? '' : formatDate(r.boughtOn)) },
    { id: 'value', header: t('ops.assets.col.value'), cell: (r) => (r.value === null ? '' : formatMoney(r.value)) },
    { id: 'status', header: t('ops.col.status'), cell: (r) => t(r.active ? 'ops.assets.inUse' : 'ops.assets.retiredStatus') },
    { id: 'actions', header: t('ops.col.actions'), cell: (r) => (
      <Menu label={t('ops.routines.actionsFor', { title: r.name })} items={[
        { label: t('ops.assets.maintenance'), onSelect: () => setPlanning(r) },
        { label: t('ops.assets.edit'), onSelect: () => setEditing(r) },
        { label: t(r.active ? 'ops.assets.retire' : 'ops.assets.restore'), onSelect: () => retire(r) }]} />
    ) },
  ];
  if (!maySetUp) return <PageState title={t('ops.assets.title')} action={<HomeLink />}><p>{t('ops.assets.cannot')}</p></PageState>;
  return (
    <>
      <h1>{t('ops.assets.title')}</h1>
      <p>{t('ops.assets.intro')}</p>
      <div className="admin-toolbar">
        <button type="button" className="kit-button kit-button-primary" onClick={() => setEditing('new')}>{t('ops.assets.add')}</button>
      </div>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      <DataTable caption={t('ops.assets.title')} columns={columns} rowKey={(r) => r.id} empty={t('ops.assets.empty')} list={wholeList(q, (d) => d.items)} />
      <Dialog open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }} title={t(editing === 'new' ? 'ops.assets.add' : 'ops.assets.edit')}>
        {editing === null ? null : (
          <Form key={editing === 'new' ? 'new' : editing.id} schema={assetForm} saved={false} messages={{ unknown_person: t('ops.err.unknown_person') }}
            defaultValues={asForm(editing === 'new' ? undefined : editing)}
            onSubmit={async (v) => {
              if (editing === 'new') await create.submit(fields(v));
              else await change.submit({ id: editing.id, ...fields(v), active: editing.active });
              setEditing(null);
              later(t('ops.assets.saved'));
            }}>
            <TextField name="name" label={t('ops.assets.name')} autoComplete="off" />
            <TextField name="serial" label={t('ops.assets.serial')} autoComplete="off" />
            <TextField name="place" label={t('ops.assets.place')} autoComplete="off" />
            <TextField name="boughtOn" label={t('ops.assets.bought')} type="date" />
            <TextField name="value" label={t('ops.assets.value')} inputMode="decimal" autoComplete="off" />
            <SelectField name="holder" label={t('ops.assets.holder')} placeholder={t('ops.assets.nobody')}
              options={people.map((p) => ({ value: p.id, label: p.displayName }))} />
            <div className="kit-actions"><CloseButton>{t('ops.routines.cancel')}</CloseButton><SubmitButton>{t('ops.assets.save')}</SubmitButton></div>
          </Form>
        )}
      </Dialog>
      <Dialog open={planning !== null} onOpenChange={(o) => { if (!o) setPlanning(null); }} title={t('ops.assets.maintenanceOf', { name: planning?.name ?? '' })}>
        {planning === null ? null : <Plans asset={planning} people={people} />}
      </Dialog>
    </>
  );
}
