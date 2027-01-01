'use client';
// Number series (RAD-133 on RAD-132's contract, ADR-006 §3): each series' prefix in force this financial year, next
// year's, and the next number. settings:read sees them; settings:write (the second factor, a reason) changes a prefix.
// A year keeps the prefix its first number drew, so a change for next year takes effect from next year's first day, and
// one for this year is offered only while no number has been drawn in it (the server holds the same line: series_in_use).
// A series that never resets (the Service No, ADR-011 §3) keeps its prefix; an admin moves its next number forward.
import { ReadFailure } from '../../../../components/ui/page-state.tsx';
import { listNumberSeries, setSeriesNext, setSeriesPrefix } from '@radcore/lib-platform/contract';
import { formatDate } from '@radcore/lib-common';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../components/ui/dialog/form-dialog.tsx';
import { RadioField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { MESSAGES } from '../shared.tsx';
import type { Series } from '../settings/types.ts';

const shape = setSeriesPrefix.input.shape;
// Capitals are what a prefix is, so typing lower case reads as the capitals; the server's rule still decides.
const schema = z.object({ prefix: z.string().trim().toUpperCase().pipe(shape.prefix), from: shape.from, reason: shape.reason });
const SERIES_MESSAGES = { ...MESSAGES, series_in_use: t('admin.series.err.in_use'),
  series_not_yearly: t('admin.series.err.not_yearly') };
const nextSchema = z.object({ next: z.string().trim().regex(/^[0-9]+$/, t('admin.series.next.digits')).transform(Number)
  .pipe(setSeriesNext.input.shape.next), reason: shape.reason });
const NEXT_MESSAGES = { ...MESSAGES, behind_last_number: t('admin.series.err.behind') };

export default function NumberSeriesPage() {
  const mayWrite = useMe().permissions.includes('settings:write');
  const q = useApiQuery(listNumberSeries, {});
  const save = useApiMutation(setSeriesPrefix, { invalidates: [listNumberSeries] });
  const saveNext = useApiMutation(setSeriesNext, { invalidates: [listNumberSeries] });
  const [changing, setChanging] = useState<Series | null>(null);
  const [moving, setMoving] = useState<Series | null>(null);
  const data = q.data;

  if (q.error !== null) return <ReadFailure error={q.error} retry={q.refetch} />;
  if (data === undefined) return <p>{t('loading')}</p>;
  const { thisYear, nextYear } = data;
  const fromNext = t('admin.series.fromNext', { when: formatDate(nextYear.start), year: nextYear.label });

  return (
    <>
      <h1>{t('admin.series.title')}</h1>
      <p>{t('admin.series.intro', { year: thisYear.label })}</p>
      <Table stack caption={t('admin.series.title')} rows={data.series} rowKey={(s) => s.key} columns={[
        { header: t('admin.series.col.series'), cell: (s) => s.label },
        { header: t('admin.series.col.thisYear', { year: thisYear.label }), cell: (s) => s.prefixThisYear },
        { header: t('admin.series.col.nextYear', { year: nextYear.label }), cell: (s) => s.prefixNextYear },
        { header: t('admin.series.col.next'), cell: (s) => s.next },
        mayWrite && { header: t('admin.users.col.actions'), cell: (s) => (
          <div className="kit-actions">
            {s.yearly && <button type="button" className="kit-button" onClick={() => setChanging(s)}
              aria-label={t('admin.series.changeFor', { name: s.label })}>{t('admin.series.change')}</button>}
            {s.settable && <button type="button" className="kit-button" onClick={() => setMoving(s)}
              aria-label={t('admin.series.nextFor', { name: s.label })}>{t('admin.series.next')}</button>}
          </div>
        ) },
      ]} />

      <Dialog open={changing !== null} onOpenChange={(open) => { if (!open) setChanging(null); }}
        title={t('admin.series.change.title', { name: changing?.label ?? '' })} description={t('admin.series.change.body', { when: formatDate(nextYear.start), year: nextYear.label })}>
        {changing === null ? null : (
          <Form schema={schema} saved={false} messages={SERIES_MESSAGES}
            defaultValues={{ prefix: changing.prefixNextYear, from: 'next_year', reason: '' }}
            onSubmit={async (v) => {
              const done = await save.submit({ key: changing.key, ...v });
              setChanging(null);
              later(t('admin.series.changed', { name: changing.label, prefix: v.prefix, from: done.fromYear }));
            }}>
            <TextField name="prefix" label={t('admin.series.prefix')} hint={t('admin.series.prefix.hint')} autoComplete="off" autoCapitalize="characters" />
            <RadioField name="from" label={t('admin.series.from')} options={[
              { value: 'next_year', label: fromNext },
              ...(changing.thisYearDrawn ? [] : [{ value: 'this_year', label: t('admin.series.fromNow', { year: thisYear.label }) }]),
            ]} hint={changing.thisYearDrawn ? t('admin.series.drawn', { year: thisYear.label }) : undefined} />
            <TextAreaField name="reason" label={t('admin.reason')} />
            <FormActions cancel={t('admin.cancel')} submit={t('admin.series.save')} />
          </Form>
        )}
      </Dialog>

      <Dialog open={moving !== null} onOpenChange={(open) => { if (!open) setMoving(null); }}
        title={t('admin.series.next.title', { name: moving?.label ?? '' })} description={t('admin.series.next.body', { next: moving?.next ?? '' })}>
        {moving === null ? null : (
          <Form schema={nextSchema} saved={false} messages={NEXT_MESSAGES} defaultValues={{ next: '', reason: '' }}
            onSubmit={async (v) => {
              const done = await saveNext.submit({ key: moving.key, ...v });
              setMoving(null);
              later(t('admin.series.next.done', { name: moving.label, next: done.next }));
            }}>
            <TextField name="next" label={t('admin.series.next.number')} inputMode="numeric" autoComplete="off" />
            <TextAreaField name="reason" label={t('admin.reason')} />
            <FormActions cancel={t('admin.cancel')} submit={t('admin.series.next.save')} />
          </Form>
        )}
      </Dialog>
    </>
  );
}
