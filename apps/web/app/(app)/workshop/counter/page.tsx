'use client';
// The forms waiting at the counter (RAD-181, ADR-011 §2, jobs:intake): what customers filled in from the poster. "Receive
// device" opens the desk's intake form filled from the customer's form (it numbers the job); "Never handed over" deletes
// the form, which holds personal data and has no number.
import { discardCounterForm, listCounterForms, listJobModels } from '@radcore/lib-service/contract';
import { formatMoment } from '@radcore/lib-common';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';

type Row = z.output<typeof listCounterForms.output>['forms'][number];

export default function CounterFormsPage() {
  const may = useMe().permissions.includes('jobs:intake');
  const q = useApiQuery(listCounterForms, {}, { enabled: may });
  const models = useApiQuery(listJobModels, {}, { enabled: may });
  const discard = useApiMutation(discardCounterForm, { invalidates: [listCounterForms] });
  const [problem, setProblem] = useState('');
  const modelName = (f: Row) => models.data?.items.find((m) => m.itemId === f.itemId)?.name ?? f.modelText ?? '—';
  const drop = async (f: Row) => {
    setProblem('');
    try {
      await discard.submit({ id: f.id });
      later(t('counter.staff.discarded'));
    } catch (e) {
      setProblem(e instanceof ApiError && e.code === 'not_found' ? t('counter.staff.err.not_found') : t('counter.staff.failed'));
    }
  };
  const columns: Column<Row>[] = [
    { id: 'reference', header: t('counter.staff.reference'), cell: (f) => <strong>{f.reference}</strong> },
    { id: 'customer', header: t('counter.staff.customer'), cell: (f) => `${f.name}, ${f.phone}` },
    { id: 'device', header: t('counter.staff.device'), cell: modelName },
    { id: 'issue', header: t('counter.staff.issue'), cell: (f) => f.issue },
    { id: 'files', header: t('counter.staff.files'), cell: (f) => t('counter.staff.files.n', { photos: String(f.photos),
      signed: f.signed ? t('counter.staff.signed.yes') : t('counter.staff.signed.no') }) },
    { id: 'sent', header: t('counter.staff.sent'), cell: (f) => formatMoment(f.at) },
    { id: 'act', header: '', cell: (f) => (
      <span className="kit-actions">
        <Link className="kit-button" href={`/workshop/intake?form=${f.id}`}>{t('counter.staff.receive')}</Link>
        <button type="button" className="kit-button" disabled={discard.isPending} onClick={() => void drop(f)}>{t('counter.staff.discard')}</button>
      </span>) },
  ];
  if (!may) return <><h1>{t('counter.staff.title')}</h1><p className="admin-notice">{t('counter.staff.cannot')}</p></>;
  return (
    <>
      <h1>{t('counter.staff.title')}</h1>
      <p>{t('counter.staff.intro')}</p>
      <p><Link href="/workshop/counter/poster">{t('counter.staff.poster')}</Link></p>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      <DataTable caption={t('counter.staff.title')} columns={columns} rowKey={(f) => f.id} empty={t('counter.staff.empty')} list={wholeList(q, (d) => d.forms)} />
    </>
  );
}
