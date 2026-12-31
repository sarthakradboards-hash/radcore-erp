'use client';
// The parallel month (RAD-170 on RAD-167's #766; ADR-009 §14): a day's six Vyapar exports compared with RadCore, under
// migration:write with import_files:write for the uploads; the days compared, under reports:read.
import { compareDayContract, getDayContract, listDaysContract, listFiguresContract, RECONCILIATION_FILES } from '@radcore/lib-accounts/contract';
import { formatDate, indiaDate } from '@radcore/lib-common';
import Link from 'next/link';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useId, useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { importWhenChecked } from '../../bank/statement-values.ts';
import { ImportFile } from '../import-step.tsx';
import { COLUMNS, fileName, formSchema, MESSAGES, signedBy, statusText, type FileKind } from './compare-values.ts';
import { SignWeek } from './sign-week.tsx';

type Day = z.output<typeof listDaysContract.output>['items'][number];

const columns: Column<Day>[] = [
  { id: 'date', header: t('books.compare.col.date'), cell: (d) => <Link href={`/accounts/vyapar/compare/${d.date}`}>{formatDate(d.date)}</Link> },
  { id: 'status', header: t('books.compare.col.status'), cell: (d) => statusText(d.status) },
  { id: 'differences', header: t('books.compare.differences'), numeric: true, cell: (d) => (d.comparedAt === null ? '' : String(d.differences)) },
  { id: 'unexplained', header: t('books.compare.unexplained'), numeric: true, cell: (d) => (d.comparedAt === null ? '' : String(d.unexplained)) },
  { id: 'reconciled', header: t('books.compare.reconciledBy'), cell: (d) => signedBy(d.reconciledBy, d.reconciledAt) },
  { id: 'signed', header: t('books.compare.signedBy'), cell: (d) => signedBy(d.signedBy, d.signedAt) },
];

function Upload({ mayRead }: { mayRead: boolean }) {
  const headingId = useId();
  const router = useRouter();
  const compare = useApiMutation(compareDayContract, { invalidates: [listDaysContract, getDayContract, listFiguresContract] });
  const [names, setNames] = useState<Partial<Record<FileKind, string>>>({});
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId}>{t('books.compare.upload')}</h2>
      <p>{t('books.compare.upload.intro')}</p>
      <Form aria-labelledby={headingId} schema={formSchema} messages={MESSAGES} saved={t('books.compare.started')} repeats
        defaultValues={{ date: indiaDate(new Date()), files: Object.fromEntries(RECONCILIATION_FILES.map((k) => [k, ''])) }}
        onSubmit={async (input) => {
          const { date } = await importWhenChecked(() => compare.submit(input));
          if (mayRead) router.push(`/accounts/vyapar/compare/${date}`);
        }}>
        <TextField name="date" type="date" label={t('books.compare.date')} />
        {RECONCILIATION_FILES.map((k) => (
          <ImportFile key={k} field={`files.${k}`} label={fileName(k)} columns={t('books.vyapar.columns', { columns: COLUMNS[k] })}
            name={names[k] ?? ''} locked={compare.isPending} onChosen={(name) => setNames((n) => ({ ...n, [k]: name }))} />
        ))}
        <SubmitButton>{t('books.compare.run')}</SubmitButton>
      </Form>
    </section>
  );
}

export default function ComparePage() {
  const { permissions } = useMe();
  const mayRun = permissions.includes('migration:write') && permissions.includes('import_files:write');
  const mayRead = permissions.includes('reports:read');
  const list = useApiList(listDaysContract, { filter: {} }, { enabled: mayRead });
  return (
    <>
      <h1>{t('books.compare.title')}</h1>
      <p>{t('books.compare.intro')}</p>
      {mayRun ? <Upload mayRead={mayRead} /> : <p>{t('books.compare.noRun')}</p>}
      {mayRead && permissions.includes('migration:approve') && permissions.includes('cost:read') ? <SignWeek /> : null}
      {mayRead ? <DataTable caption={t('books.compare.days')} columns={columns} rowKey={(d) => d.date} list={list} empty={t('books.compare.days.empty')} />
        : <p>{t('books.compare.noRead')}</p>}
    </>
  );
}
