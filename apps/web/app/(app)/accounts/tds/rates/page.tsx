'use client';
// TDS rates (RAD-168 on RAD-158's routes, ADR-009 §4): each section's rates by the date they start, with the limits below
// which nothing is deducted, where each comes from and whether the CA has confirmed it. tds:read; under tds:write a rate is
// added from a date, or a date's row put right, with the reason. Which rate applies to a payment is the server's to pick.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listTdsRates, listTdsSections, setTdsRate } from '@radcore/lib-accounts/contract';
import { useId, useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import '../../../../../components/ui/form/form.css';
import { CloseButton, Dialog } from '../../../../../components/ui/dialog/dialog.tsx';
import { CheckboxField, RadioField, SelectField, TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { announce } from '../../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asWritten } from '../../../admin/decimal.ts';
import { sectionLabel } from '../../payments/payment-values.ts';
import { newRate, RATE_MESSAGES, rateSchema, rateToForm, type Rate, type RateInput } from './rate-values.ts';

type Section = { id: string; code: string; name: string; payee: 'individual' | 'other' | 'any' };
const limit = (v: string | null) => (v === null ? t('books.tds.noLimit') : formatMoney(v));

function RateDialog({ initial, locked, sections, title, onClose }: {
  initial: RateInput; locked: boolean; sections: readonly Section[]; title: string; onClose: () => void;
}) {
  const save = useApiMutation(setTdsRate, { invalidates: [listTdsRates] });
  const money = { inputMode: 'decimal', autoComplete: 'off' } as const;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} title={title}
      description={t(locked ? 'books.tds.dialog.change' : 'books.tds.dialog.body')}>
      <Form schema={rateSchema} saved={false} messages={RATE_MESSAGES} defaultValues={initial}
        onSubmit={async (v) => {
          await save.submit(v);
          onClose();
          setTimeout(() => announce(t('books.tds.saved')), 0);
        }}>
        {/* A change keeps its row's section and date (the title names them): another would add a second rate, and none
            can be deleted (e2e-playwright on #490). */}
        {locked ? null : (
          <>
            <SelectField name="sectionId" label={t('books.tds.section')} placeholder={t('books.tds.section.pick')}
              options={sections.map((s) => ({ value: s.id, label: sectionLabel(s) }))} />
            <TextField name="effectiveFrom" label={t('books.tds.from')} hint={t('books.tds.from.hint')} type="date" />
          </>
        )}
        <TextField name="rate" label={t('books.tds.rate')} {...money} />
        <TextField name="rateNoPan" label={t('books.tds.rateNoPan')} {...money} />
        <TextField name="singleLimit" label={t('books.tds.singleLimit')} hint={t('books.tds.limit.hint')} {...money} />
        <TextField name="yearlyLimit" label={t('books.tds.yearlyLimit')} hint={t('books.tds.limit.hint')} {...money} />
        <RadioField name="limitKind" label={t('books.tds.limitKind')}
          options={(['whole', 'excess'] as const).map((k) => ({ value: k, label: t(`books.tds.limitKind.${k}`) }))} />
        <TextField name="source" label={t('books.tds.source')} hint={t('books.tds.source.hint')} autoComplete="off" />
        <TextAreaField name="note" label={t('books.tds.note')} />
        <CheckboxField name="confirmed" label={t('books.tds.confirmed')} />
        <TextAreaField name="reason" label={t('books.reason')} />
        <div className="kit-actions">
          <CloseButton>{t('books.cancel')}</CloseButton>
          <SubmitButton>{t('books.tds.save')}</SubmitButton>
        </div>
      </Form>
    </Dialog>
  );
}

function Rates({ sections, mayWrite }: { sections: readonly Section[]; mayWrite: boolean }) {
  const [section, setSection] = useState('');
  const [editing, setEditing] = useState<{ title: string; initial: RateInput; locked: boolean } | null>(null);
  const filterId = useId();
  const list = useApiList(listTdsRates, { filter: section === '' ? {} : { sectionId: section } });
  const change = (r: Rate) => ({ section: r.sectionCode, from: formatDate(r.effectiveFrom) });
  const columns: Column<Rate>[] = [
    { id: 'section', header: t('books.tds.section'), cell: (r) => r.sectionCode },
    { id: 'from', header: t('books.tds.from'), cell: (r) => formatDate(r.effectiveFrom) },
    { id: 'rate', header: t('books.tds.rate'), numeric: true, cell: (r) => asWritten(r.rate) },
    { id: 'rateNoPan', header: t('books.tds.rateNoPan'), numeric: true, cell: (r) => asWritten(r.rateNoPan) },
    { id: 'single', header: t('books.tds.singleLimit'), numeric: true, cell: (r) => limit(r.singleLimit) },
    { id: 'yearly', header: t('books.tds.yearlyLimit'), numeric: true, cell: (r) => limit(r.yearlyLimit) },
    { id: 'kind', header: t('books.tds.limitKind'), cell: (r) => t(`books.tds.limitKind.${r.limitKind}`) },
    { id: 'source', header: t('books.tds.source'), cell: (r) => (r.note === null ? r.source : `${r.source} (${r.note})`) },
    { id: 'confirmed', header: t('books.tds.col.ca'), cell: (r) => t(r.confirmed ? 'books.tds.ca.yes' : 'books.tds.ca.no') },
    ...(mayWrite ? [{ id: 'actions', header: t('books.tds.col.actions'), cell: (r: Rate) => (
      <button type="button" className="kit-button" aria-label={t('books.tds.change.for', change(r))}
        onClick={() => setEditing({ title: t('books.tds.change.title', change(r)), initial: rateToForm(r), locked: true })}>{t('books.tds.change')}</button>
    ) }] : []),
  ];
  return (
    <>
      <div className="admin-toolbar">
        <div className="kit-field">
          <label htmlFor={filterId}>{t('books.tds.filter')}</label>
          <select id={filterId} value={section} onChange={(e) => setSection(e.currentTarget.value)}>
            <option value="">{t('books.tds.filter.all')}</option>
            {sections.map((s) => <option key={s.id} value={s.id}>{sectionLabel(s)}</option>)}
          </select>
        </div>
        {mayWrite ? (
          <button type="button" className="kit-button kit-button-primary"
            onClick={() => setEditing({ title: t('books.tds.add.title'), initial: newRate(section), locked: false })}>{t('books.tds.add')}</button>
        ) : null}
      </div>
      <DataTable caption={t('books.tds.title')} columns={columns} rowKey={(r) => r.id} list={list} empty={t('books.tds.empty')} />
      {editing === null ? null : <RateDialog {...editing} sections={sections} onClose={() => setEditing(null)} />}
    </>
  );
}

export default function TdsRatesPage() {
  const { permissions } = useMe();
  const mayRead = permissions.includes('tds:read');
  const sections = useApiQuery(listTdsSections, {}, { enabled: mayRead });
  return (
    <>
      <h1>{t('books.tds.title')}</h1>
      <p>{t('books.tds.intro')}</p>
      {!mayRead ? <p>{t('books.tds.none')}</p>
        : sections.error !== null ? (
          <div role="alert" className="kit-form-alert">
            {t('books.pay.tdsSection.failed')} <button type="button" className="kit-button" onClick={() => void sections.refetch()}>{t('error.retry')}</button>
          </div>
        ) : sections.data === undefined ? <p>{t('loading')}</p>
          : <Rates sections={sections.data.items} mayWrite={permissions.includes('tds:write')} />}
    </>
  );
}
