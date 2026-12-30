'use client';
// The forms waiting at the counter (RAD-181, ADR-011 §2, jobs:intake): what customers filled in from the poster. "Receive
// device" opens the desk's intake form filled from the customer's form (it numbers the job); "Never handed over" deletes
// the form, which holds personal data and has no number.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { discardCounterForm, listCounterForms, listJobModels } from '@radcore/lib-service/contract';
import { formatMoment } from '@radcore/lib-common';
import Link from 'next/link';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../admin/shared.tsx';
import { wholeList } from '../../admin/workshop/shared.ts';

const MESSAGES = { not_found: t('counter.staff.err.not_found'), internal: t('counter.staff.discard.failed') };
type Row = z.output<typeof listCounterForms.output>['forms'][number];

export default function CounterFormsPage() {
  const may = useMe().permissions.includes('jobs:intake');
  const q = useApiQuery(listCounterForms, {}, { enabled: may });
  const models = useApiQuery(listJobModels, {}, { enabled: may });
  const discard = useApiMutation(discardCounterForm, { invalidates: [listCounterForms] });
  const [asked, setAsked] = useState<Row | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const modelName = (f: Row) => models.data?.items.find((m) => m.itemId === f.itemId)?.name ?? f.modelText ?? '—';
  const columns: Column<Row>[] = [
    { id: 'reference', header: t('counter.staff.reference'), cell: (f) => <strong>{f.reference}</strong> },
    { id: 'customer', header: t('counter.staff.customer'), cell: (f) => `${f.name}, ${f.phone}` },
    { id: 'device', header: t('counter.staff.device'), cell: modelName },
    { id: 'issue', header: t('counter.staff.issue'), cell: (f) => f.issue },
    { id: 'files', header: t('counter.staff.files'), cell: (f) => t(f.photos === 1 ? 'counter.staff.files.one' : 'counter.staff.files.n', { photos: String(f.photos),
      signed: f.signed ? t('counter.staff.signed.yes') : t('counter.staff.signed.no') }) },
    { id: 'sent', header: t('counter.staff.sent'), cell: (f) => formatMoment(f.at) },
    { id: 'act', header: '', cell: (f) => (
      <span className="kit-actions">
        <Link className="kit-button" href={`/workshop/intake?form=${f.id}`}>{t('counter.staff.receive')}</Link>
        <button type="button" className="kit-button" onClick={() => setAsked(f)}>{t('counter.staff.discard')}</button>
      </span>) },
  ];
  if (!may) return <PageState title={t('counter.staff.title')} action={<HomeLink />}><p>{t('counter.staff.cannot')}</p></PageState>;
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>{t('counter.staff.title')}</h1>
      <p>{t('counter.staff.intro')}</p>
      <p><Link href="/workshop/counter/poster">{t('counter.staff.poster')}</Link></p>
      <DataTable caption={t('counter.staff.title')} columns={columns} rowKey={(f) => f.id} empty={t('counter.staff.empty')} list={wholeList(q, (d) => d.forms)} />
      <ConfirmDialog open={asked !== null} onOpenChange={(open) => { if (!open) setAsked(null); }} messages={MESSAGES}
        title={t('counter.staff.discard.title', { reference: asked?.reference ?? '' })} body={t('counter.staff.discard.body', { name: asked?.name ?? '' })}
        action={t('counter.staff.discard.action')} keep done={t('counter.staff.discarded')}
        onConfirm={async () => { if (asked !== null) await discard.submit({ id: asked.id }); setTimeout(() => heading.current?.focus(), 0); }} />
    </>
  );
}
