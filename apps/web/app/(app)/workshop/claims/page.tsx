'use client';
// Supplier warranty claims (W12 RAD-191, ADR-011 §10): a fitted part of a warranty job claimed back from its supplier, the claims with
// their status, and the supplier's credit note booked against an open claim (its number, date and file, a rate for each part).
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { findParties } from '@radcore/lib-accounts/contract';
import { formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { supplierCreditFiles } from '@radcore/lib-platform/contract';
import { bookClaimCredit, cancelWarrantyClaim, createWarrantyClaim, listClaimableParts, listWarrantyClaims } from '@radcore/lib-service/contract';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { PageHead } from '../../../../components/ui/page/page-head.tsx';
import '../../../../components/ui/table/table.css';
import { ConfirmDialog } from '../../admin/shared.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { useApiList, useApiMutation, useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { BillFile } from '../../purchases/bills/bill-form.tsx';
import { PickedField } from '../../sales/picked-field.tsx';
import { dated } from '../../../../components/ui/dated.tsx';

type Claim = z.output<typeof listWarrantyClaims.output>['items'][number];
const useSuppliers = (query: string) => useApiSearch(findParties, query, { params: { filter: { buysFrom: true, active: true } } });
const refresh = [listWarrantyClaims, listClaimableParts] as const;
const MESSAGES: Partial<Record<string, string>> = Object.fromEntries(['over_fitted', 'not_fitted', 'not_warranty', 'part_twice', 'not_a_supplier', 'overseas_services_only', 'unknown_party', 'unknown_item', 'account_inactive', 'not_pending', 'wrong_status',
  'rates_mismatch', 'date_before_source', 'wrong_file_kind', 'not_ready', 'upload_refused', 'no_gst_rate', 'company_profile_incomplete', 'duplicate_credit_note', 'year_not_open', 'period_locked', 'month_filed',
  'series_full'].map((c) => [c, t(`claims.err.${c}` as MessageKey)]));
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, t('claims.err.date'));
const RATE = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/, t('claims.err.rate'));
const newSchema = z.object({ jobPartId: z.string().min(1, t('claims.choose')), count: z.string().regex(/^[1-9]\d?$/, t('claims.err.quantity')),
  supplierId: z.string().min(1, t('claims.err.supplier')), notes: z.string().max(500) });
const todayInIndia = () => indiaDate(new Date());

function Credit({ claim, done }: { claim: Claim; done: () => void }) {
  const book = useApiMutation(bookClaimCredit, { invalidates: refresh });
  const schema = z.object({ noteNumber: z.string().trim().min(1, t('claims.err.number')).max(40), noteDate: DATE, businessDate: DATE, fileId: z.string().min(1, t('claims.err.file')),
    ...Object.fromEntries(claim.lines.map((l) => [`rate_${l.jobPartId}`, RATE])) });
  return (
    <Form schema={schema} saved={false} messages={MESSAGES} defaultValues={{ noteNumber: '', noteDate: todayInIndia(), businessDate: todayInIndia(), fileId: '',
      ...Object.fromEntries(claim.lines.map((l) => [`rate_${l.jobPartId}`, ''])) }}
      onSubmit={async (v) => {
        const values = v as Record<string, string>;
        await book.submit({ id: claim.id, businessDate: values['businessDate'] ?? '', noteNumber: values['noteNumber'] ?? '', noteDate: values['noteDate'] ?? '', fileId: values['fileId'] ?? '',
          rates: claim.lines.map((l) => ({ jobPartId: l.jobPartId, rate: (values[`rate_${l.jobPartId}`] ?? '') as never })) });
        later(t('claims.credited'));
        done();
      }}>
      <TextField name="noteNumber" label={t('claims.credit.number')} autoComplete="off" />
      <TextField name="noteDate" label={t('claims.credit.date')} type="date" />
      <TextField name="businessDate" label={t('claims.credit.booked')} type="date" />
      <BillFile files={supplierCreditFiles} messages={MESSAGES} label={t('claims.credit.file')} hint={t('claims.credit.file.hint')} />
      {claim.lines.map((l) => <TextField key={l.jobPartId} name={`rate_${l.jobPartId}`} label={t('claims.credit.rate', { name: l.name, n: String(l.count) })} inputMode="decimal" />)}
      <div className="kit-actions">
        <button type="button" className="kit-button" onClick={done}>{t('workshop.cancel')}</button>
        <SubmitButton>{t('claims.credit.submit')}</SubmitButton>
      </div>
    </Form>
  );
}

export default function WarrantyClaimsPage() {
  const may = useMe().permissions.includes('warranty_claims:write');
  const mayPick = useMe().permissions.includes('parties:read');
  const claims = useApiList(listWarrantyClaims, { filter: {} }, { enabled: may });
  const claimable = useApiQuery(listClaimableParts, {}, { enabled: may });
  const create = useApiMutation(createWarrantyClaim, { invalidates: refresh });
  const cancel = useApiMutation(cancelWarrantyClaim, { invalidates: refresh });
  const [cancelling, setCancelling] = useState<Claim | null>(null);
  const [booking, setBooking] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null); // the claims, whatever is in them: where focus goes when a button leaves
  const asked = useRef(false);
  // "Show more" leaves with the last page: if it took the focus with it, the list gets it.
  useEffect(() => {
    if (!asked.current || claims.hasNextPage || claims.error !== null) return;
    asked.current = false;
    if (document.activeElement === document.body) list.current?.focus();
  }, [claims.hasNextPage, claims.error]);
  const more = () => { if (!claims.isFetchingNextPage) { asked.current = true; claims.fetchNextPage(); } };
  if (!may) return <PageState title={t('claims.title')} action={<HomeLink />}><p>{t('jobs.cannot')}</p></PageState>;
  const parts = claimable.data?.parts ?? [];
  return (
    <>
      <PageHead title={t('claims.title')} intro={t('claims.intro')} />
      <h2>{t('claims.new')}</h2>
      {!mayPick ? <p className="admin-notice">{t('jobs.cannot')}</p> : parts.length === 0 ? <p>{t('claims.none.claimable')}</p> : (
        <Form schema={newSchema} saved={t('claims.made')} messages={MESSAGES} defaultValues={{ jobPartId: '', count: '1', supplierId: '', notes: '' }}
          onSubmit={async (v) => {
            await create.submit({ supplierId: v.supplierId, notes: v.notes === '' ? null : v.notes, lines: [{ jobPartId: v.jobPartId, count: Number(v.count) }] });
          }}>
          <SelectField name="jobPartId" label={t('claims.part')} placeholder={t('claims.choose')}
            options={parts.map((p) => ({ value: p.jobPartId, label: t('claims.part.option', { job: p.number ?? '—', name: p.name, sku: p.sku, left: String(p.left), fitted: String(p.fitted) }) }))} />
          <TextField name="count" label={t('claims.quantity')} inputMode="numeric" />
          <PickedField name="supplierId" label={t('claims.supplier')} initial={null} useSearch={useSuppliers} optionLabel={(p) => p.name} />
          <TextField name="notes" label={t('claims.notes')} />
          <SubmitButton>{t('claims.make')}</SubmitButton>
        </Form>
      )}
      <h2>{t('claims.list')}</h2>
      <div ref={list} className="kit-card" role="group" aria-label={t('claims.list')} tabIndex={-1}>
      {claims.items.length > 0 ? (
        <ul>
          {claims.items.map((c) => (
            <li key={c.id}>
              <span className="kit-badge">{t(`claims.status.${c.status}` as MessageKey)}</span>{' '}
              {dated(t('claims.line', { supplier: c.supplier, date: formatDate(c.claimedOn), parts: c.lines.map((l) => `${l.count} × ${l.name} (${l.number ?? '—'})`).join(', ') }))}
              {c.credit === null ? null : ` ${t('claims.credit.line', { number: c.credit.noteNumber, total: formatMoney(c.credit.total) })}`}{' '}
              {c.status !== 'open' ? null : booking === c.id ? <Credit claim={c} done={() => setBooking(null)} /> : (
                <>
                  <button type="button" className="kit-button" onClick={() => setBooking(c.id)}>{t('claims.credit.book')}</button>{' '}
                  <button type="button" className="kit-button" onClick={() => setCancelling(c)}>{t('claims.cancel')}</button>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : claims.error !== null ? null : <p>{t(claims.isPending ? 'loading' : 'claims.none')}</p>}
      <p role="status">{claims.items.length === 0 ? '' : t('kit.table.shown', { count: String(claims.items.length) })}</p>
      </div>
      {/* By the button: where there is a next page, pressing it again is the retry. */}
      {claims.error === null ? null : (
        <div role="alert" className="kit-form-alert">
          {t(claims.hasNextPage ? 'claims.err.more' : 'claims.err.load')}{' '}
          {claims.hasNextPage ? null : (
            <button type="button" className="kit-button" onClick={() => { list.current?.focus(); claims.refetch(); }}>{t('error.retry')}</button>
          )}
        </div>
      )}
      {claims.hasNextPage ? (
        <button type="button" className="kit-button" onClick={more} aria-disabled={claims.isFetchingNextPage} aria-busy={claims.isFetchingNextPage}>{t('kit.table.more')}</button>
      ) : null}
      <ConfirmDialog open={cancelling !== null} onOpenChange={(o) => { if (!o) setCancelling(null); }} messages={MESSAGES} title={t('claims.cancel.title')}
        body={t('claims.cancel.body')} action={t('claims.cancel')} keep done={t('claims.cancelled')}
        onConfirm={async () => { if (cancelling !== null) await cancel.submit({ id: cancelling.id }); }} />
    </>
  );
}
