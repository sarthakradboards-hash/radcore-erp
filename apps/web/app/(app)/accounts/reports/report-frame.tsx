'use client';
// What the report screens share (RAD-169 on RAD-160's reports): the reports:read gate, the dates kept in the address,
// loading and retry, and a read-only table whose first column names the row.
import { FailedNote, HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { dec, formatMoney } from '@radcore/lib-common';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useId, useRef, type ReactNode } from 'react';
import { useFormContext, type DefaultValues } from 'react-hook-form';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { keepWhole } from '../../../../components/ui/table/keep-whole.tsx';
import { StackBox } from '../../../../components/ui/table/table.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { askedDates } from './asked-dates.ts';

export function ReportPage({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  if (!useMe().permissions.includes('reports:read')) return <PageState title={t('state.noAccess')} action={<HomeLink />}><p>{t('reports.cannot')}</p></PageState>;
  return (
    <>
      <h1>{title}</h1>
      <p>{intro}</p>
      <Suspense fallback={<p>{t('loading')}</p>}>{children}</Suspense>
    </>
  );
}

export function useAskedDates<T extends Record<string, string>>(schema: z.ZodType<T>, fallback: T): T {
  return askedDates(schema, useSearchParams(), fallback);
}

/** Keeps the boxes on the address's dates (the menu link, Back) without remounting the form, which would drop focus. */
function Follow({ values }: { values: Record<string, string> }) {
  const { reset } = useFormContext();
  const text = JSON.stringify(values);
  useEffect(() => reset(JSON.parse(text) as Record<string, string>), [reset, text]);
  return null;
}

/** `children`: what else the report is picked by (an account, a party), above the dates. */
export function DatesForm<T extends Record<string, string>>({ schema, values, fields, children }: {
  schema: z.ZodType<T, T>; values: T; fields: readonly { name: keyof T & string; label: string }[]; children?: ReactNode;
}) {
  const router = useRouter();
  return (
    <Form schema={schema} saved={false} filter defaultValues={values as DefaultValues<T>}
      onSubmit={async (v: T) => {
        // The page's other choices (Ageing's side) stay in the address.
        router.replace(`?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(window.location.search)), ...v }).toString()}`);
      }}>
      <Follow values={values} />
      {children}
      {fields.map((f) => <TextField key={f.name} name={f.name} label={f.label} type="date" />)}
      <SubmitButton>{t('reports.show')}</SubmitButton>
    </Form>
  );
}

export function Loaded<T>({ q, children }: {
  q: { data: T | undefined; error: Error | null; refetch: () => unknown }; children: (data: T) => ReactNode;
}) {
  // Try again goes away while the report loads, so focus first moves to this box, which stays (e2e-playwright on #502).
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box} className="report-results" role="group" aria-label={t('reports.results')} tabIndex={-1}>
      {q.error !== null ? (
        <FailedNote error={q.error} retry={() => { box.current?.focus(); void q.refetch(); }} />
      ) : q.data === undefined ? <p>{t('loading')}</p> : children(q.data)}
    </div>
  );
}

type Col = { label: string; numeric?: boolean };

/** `foot` is the totals row, the server's own figures, where the table has one. */
export function ReportTable({ caption, cols, rows, foot }: {
  caption: string; cols: readonly Col[]; rows: readonly { key: string; cells: ReactNode[] }[]; foot?: ReactNode[];
}) {
  const id = useId();
  const line = (cells: ReactNode[]) => cells.map((c, i) => (i === 0 ? <th key={i} scope="row">{keepWhole(c)}</th>
    : <td key={i} className={cols[i]?.numeric ? 'kit-numeric' : undefined} data-label={cols[i]?.label}>{keepWhole(c)}</td>));
  return (
    <StackBox stack>
      <div className="kit-table-scroll" role="region" aria-labelledby={id} tabIndex={0}>
        <table>
          <caption id={id}>{caption}</caption>
          <thead>
            <tr>{cols.map((c) => <th key={c.label} scope="col" className={c.numeric ? 'kit-numeric' : undefined}>{c.label}</th>)}</tr>
          </thead>
          <tbody>
            {rows.length === 0 ? <tr><td colSpan={cols.length}>{t('reports.none')}</td></tr>
              : rows.map((r) => <tr key={r.key}>{line(r.cells)}</tr>)}
          </tbody>
          {foot === undefined ? null : <tfoot><tr>{line(foot)}</tr></tfoot>}
        </table>
      </div>
    </StackBox>
  );
}

/** A debit or a credit; the side a line isn't on stays empty. */
export const side = (m: string) => (dec(m).isZero() ? '' : formatMoney(m));

/** An account as a statement names it. */
export const accountName = (a: { code: string | null; name: string }) => (a.code === null ? a.name : `${a.code} ${a.name}`);
