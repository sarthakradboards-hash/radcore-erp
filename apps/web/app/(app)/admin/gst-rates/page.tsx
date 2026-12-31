'use client';
// GST rates (RAD-99 on RAD-91's contracts): each HSN code's rate from a date, with the notification it comes from.
// gst:read sees them a page at a time, narrowed by an HSN prefix, and can ask what rate applies to an item's HSN on a
// date; no rate there is said as such, never read as 0% (RC-115). gst:write adds a rate from a new date, or corrects
// the row for the same code and date, with a reason; nothing is deleted. A row's Correct button starts the form on that
// row's values, its supply kind included. The rules (which row wins) are the server's.
import { formatDate, indiaDate } from '@radcore/lib-common';
import { getGstRateInForce, listGstRates, setGstRate } from '@radcore/lib-gst/contract';
import { useEffect, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { asWritten } from '../decimal.ts';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { SearchBox } from '../../../../components/ui/form/search-box.tsx';
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { ApiError, callContract } from '../../../../lib/api-client.ts';
import { useApiList, useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { MESSAGES } from '../shared.tsx';
import type { GstRate } from '../types.ts';
import { kindAfter, kindsFor, rateDefaults, rateSchema } from './rate-values.ts';

const columns: Column<GstRate>[] = [
  { id: 'hsn', header: t('admin.gst.hsn'), cell: (r) => r.hsn },
  { id: 'from', header: t('admin.gst.from'), cell: (r) => formatDate(r.effectiveFrom) },
  { id: 'rate', header: t('admin.gst.rate'), cell: (r) => `${asWritten(r.rate)}%`, numeric: true },
  { id: 'source', header: t('admin.gst.source'), cell: (r) => r.source },
  { id: 'note', header: t('admin.gst.note'), cell: (r) => r.note ?? '' },
];

/** What the supply is, from the kinds the typed rate allows. Changing the rate moves the choice with it. */
function SupplyKind() {
  const { control, getValues, setValue } = useFormContext();
  const rate = String(useWatch({ control, name: 'rate' }));
  const kinds = kindsFor(rate);
  // Only a change of rate moves it: the form's own start, a corrected row's kind, is left alone.
  const was = useRef(rate);
  useEffect(() => {
    if (was.current === rate) return;
    was.current = rate;
    setValue('supplyKind', kindAfter(rate, String(getValues('supplyKind'))));
  }, [rate, getValues, setValue]);
  return (
    <SelectField name="supplyKind" label={t('admin.gst.kind')} hint={t('admin.gst.kind.hint')}
      {...(kinds.length === 1 ? {} : { placeholder: t('admin.gst.kind.pick') })}
      options={kinds.map((k) => ({ value: k, label: t(`admin.gst.kind.${k}`) }))} />
  );
}

/** Someone without gst:read who types the address gets one card: every part of the page would only refuse them. */
export default function GstRatesPage() {
  if (!useMe().permissions.includes('gst:read')) return <PageState title={t('state.noAccess')} action={<HomeLink />}><p>{t('admin.gst.noRead')}</p></PageState>;
  return <GstRates />;
}

function GstRates() {
  const mayWrite = useMe().permissions.includes('gst:write');
  const [hsn, setHsn] = useState('');
  const list = useApiList(listGstRates, { filter: hsn === '' ? {} : { hsn } });
  // The dialog's form: closed, a new rate, or a row to correct.
  const [editing, setEditing] = useState<{ row: GstRate | null } | null>(null);
  const withActions: Column<GstRate>[] = mayWrite ? [...columns, { id: 'actions', header: t('admin.users.col.actions'), cell: (r) => (
    <button type="button" className="kit-button" aria-label={t('admin.gst.correct.for', { hsn: r.hsn, from: formatDate(r.effectiveFrom) })}
      onClick={() => setEditing({ row: r })}>{t('admin.gst.correct')}</button>
  ) }] : columns;
  const save = useApiMutation(setGstRate, { invalidates: [listGstRates] });
  const [found, setFound] = useState<string>('');

  return (
    <>
      <h1>{t('admin.gst.title')}</h1>
      <p>{t('admin.gst.intro')}</p>
      <div className="admin-toolbar">
        <SearchBox label={t('admin.gst.search')} action={t('admin.audit.apply')} onSearch={setHsn} maxLength={8} />
        {mayWrite ? (
          <button type="button" className="kit-button kit-button-primary" onClick={() => setEditing({ row: null })}>{t('admin.gst.add')}</button>
        ) : null}
      </div>
      <DataTable caption={t('admin.gst.title')} columns={withActions} rowKey={(r) => r.id} list={list} empty={t('admin.gst.empty')} />

      <h2 id="in-force-title">{t('admin.gst.inForce')}</h2>
      <p>{t('admin.gst.inForce.intro')}</p>
      <Form aria-labelledby="in-force-title" schema={getGstRateInForce.input} filter saved={false} messages={MESSAGES}
        defaultValues={{ hsn: '', on: indiaDate(new Date()) }}
        onSubmit={async (v) => {
          setFound('');
          try {
            const r = await callContract(getGstRateInForce, v);
            setFound(t('admin.gst.inForce.found', { rate: asWritten(r.rate), hsn: r.hsn, from: formatDate(r.effectiveFrom), source: r.source }));
          } catch (e) {
            if (!(e instanceof ApiError && e.code === 'no_gst_rate')) throw e;
            setFound(t('admin.gst.inForce.none', { hsn: v.hsn, on: formatDate(v.on) }));
          }
        }}>
        <TextField name="hsn" label={t('admin.gst.itemHsn')} hint={t('admin.items.hsn.hint')} inputMode="numeric" autoComplete="off" />
        <TextField name="on" label={t('admin.gst.on')} type="date" />
        <SubmitButton>{t('admin.gst.inForce.ask')}</SubmitButton>
      </Form>
      <p role="status">{found}</p>

      <FormDialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null); }} title={t('admin.gst.add')}
        description={t('admin.gst.add.hint')} schema={rateSchema} defaultValues={rateDefaults(editing?.row ?? null, indiaDate(new Date()))}
        messages={MESSAGES} cancel={t('admin.cancel')} action={t('admin.gst.save')} onSubmit={async (v) => {
          await save.submit(v);
          setEditing(null);
          later(t('admin.gst.saved', { hsn: v.hsn, from: formatDate(v.effectiveFrom) }));
        }}>
        <TextField name="hsn" label={t('admin.gst.hsn')} hint={t('admin.gst.hsn.hint')} inputMode="numeric" autoComplete="off" />
        <TextField name="effectiveFrom" label={t('admin.gst.from')} type="date" />
        <TextField name="rate" label={t('admin.gst.rate.field')} hint={t('admin.gst.rate.hint')} inputMode="decimal" autoComplete="off" />
        <SupplyKind />
        <TextField name="source" label={t('admin.gst.source')} hint={t('admin.gst.source.hint')} autoComplete="off" />
        <TextAreaField name="note" label={t('admin.gst.note.field')} />
        <TextAreaField name="reason" label={t('admin.reason')} />
      </FormDialog>
    </>
  );
}
