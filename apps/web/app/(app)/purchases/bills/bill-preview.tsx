'use client';
// What the bill form shows beside what's typed (RAD-277): the supplier's GSTIN on file, and the server's working of the
// lines (previewPurchaseBill) as they're filled in. Nothing is added up here.
import { getParty } from '@radcore/lib-accounts/contract';
import { previewPurchaseBill } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { SubmitButton } from '../../../../components/ui/form/form.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { useDebounced } from '../../sales/quick-bill/quick-bill-extras.tsx';
import { Foot } from '../../sales/quick-bill/quick-bill-form.tsx';
import { AmountsSummary } from '../../sales/shared.tsx';
import { costWords, PURCHASE_MESSAGES, ReadFailed } from '../shared.tsx';
import { rcmTax } from './bill-shared.tsx';
import type { BillInput, BillLineInput } from './bill-values.ts';

/** The GSTIN box, with the one on file beside it: shown, not filled in, since typing it is the check against their paper
 * (ADR-008 §7). */
export function GstinField() {
  const { control } = useFormContext<BillInput>();
  const [supplierId, typed] = useWatch({ control, name: ['supplierId', 'supplierGstin'] });
  const may = useMe().permissions.includes('parties:read');
  const party = useApiQuery(getParty, { id: supplierId }, { enabled: may && supplierId !== '' }).data;
  const said = typed.trim().toUpperCase();
  return (
    <div className="kit-field">
      <TextField name="supplierGstin" label={t('purchases.bill.supplierGstin')} hint={t('purchases.bill.gstin.hint')} autoComplete="off" />
      {party === undefined ? null : <p className="kit-field-hint">{party.gstin === null ? t('purchases.bill.gstin.none') : t('purchases.bill.gstin.onFile', { gstin: party.gstin })}</p>}
      <p role="status" className="kit-field-error">{/* Not while it's still being typed: a GSTIN is 15 characters. */party === undefined || said.length < 15 || said === party.gstin ? '' : t('purchases.bill.gstin.differs')}</p>
    </div>
  );
}

const lineShape = previewPurchaseBill.input.shape.lines.element;

/** The server's working of every item line, and which row of the form each answer is for; asked once each line has its
 * figures. An answer shows only while it is for what's typed now, so it's never set against another line. */
function usePreview() {
  const { control } = useFormContext<BillInput>();
  const [supplierId, supplierInvoiceDate, stated, lines] = useWatch({ control, name: ['supplierId', 'supplierInvoiceDate', 'statedTotal', 'lines'] });
  const rows: number[] = [];
  const sent = lines.flatMap((l: BillLineInput, i) => {
    if (l.kind === 'section' || l.kind === 'note') return [];
    rows.push(i);
    const parsed = lineShape.safeParse(l.kind === 'charge' ? { ...l, hsn: l.hsn.trim(), amount: l.amount.trim(), expenseCategoryId: l.expenseCategoryId || null,
      expenseAccountId: l.expenseAccountId || null } : { ...l, qty: l.qty.trim(), rate: l.rate.trim() });
    return parsed.success ? [parsed.data] : [];
  });
  // A total not yet a number is left out: the figures don't wait for it.
  const total = previewPurchaseBill.input.shape.statedTotal.safeParse(stated.trim() || undefined);
  const whole = previewPurchaseBill.input.safeParse({ supplierId, supplierInvoiceDate, lines: sent, statedTotal: total.data });
  const ready = sent.length === rows.length && whole.success;
  const typed = ready ? JSON.stringify(whole.data) : null;
  const settled = useDebounced(typed, 600);
  const input = typed === null || settled !== typed ? null : JSON.parse(settled) as NonNullable<typeof whole.data>;
  const read = useApiQuery(previewPurchaseBill, input as NonNullable<typeof input>, { enabled: input !== null });
  const data = input === null ? undefined : read.data;
  const failed = input !== null && read.error !== null;
  return { data, failed: failed ? read : null, working: ready && data === undefined && !failed, rows };
}

const Preview = createContext<ReturnType<typeof usePreview> | null>(null);
/** Asks once for the whole form (a bill may have 200 lines), for the totals and each line to read. */
export function PreviewProvider({ children }: { children: ReactNode }) {
  const preview = usePreview();
  const { data } = preview;
  const broke = preview.failed !== null;
  // The working above the lines grows and shrinks with each answer: the box being typed in is brought back clear of the foot.
  useEffect(() => {
    const box = document.activeElement;
    if (box?.matches('input, select, textarea') === true) box.scrollIntoView({ block: 'nearest' });
  }, [data, broke]);
  return <Preview.Provider value={preview}>{children}</Preview.Provider>;
}

export function Worked() {
  const { data, failed, working } = useContext(Preview) ?? { data: undefined, failed: null, working: false };
  return (
    <section aria-labelledby="bill-worked">
      <h2 id="bill-worked">{t('purchases.bill.worked.title')}</h2>
      {failed !== null ? <ReadFailed message={failed.error instanceof ApiError ? PURCHASE_MESSAGES[failed.error.code] ?? failed.error.message : t('purchases.bill.worked.failed')}
        retry={() => void failed.refetch()} /> : data === undefined ? <p className="kit-field-hint">{t(working ? 'purchases.bill.worked.working' : 'purchases.bill.worked.needs')}</p> : (
        <>
          {data.mismatch === null ? null : <p role="alert" className="kit-form-alert">{data.mismatch}</p>}
          {data.beforeTds ? <p className="kit-field-hint">{t('purchases.bill.worked.beforeTds')}</p> : null}
          <AmountsSummary number={null} amounts={data.amounts} />
          {data.amounts.reverseCharge === null ? null
            : <p>{t('purchases.bill.col.rcm')}: {rcmTax({ reverseCharge: data.amounts.reverseCharge } as Parameters<typeof rcmTax>[0])}</p>}
        </>
      )}
    </section>
  );
}

/** The total beside Save, on screen while any line is typed (walk finding 19): New invoice's foot. */
export function BillFoot({ submit }: { submit: string }) {
  const preview = useContext(Preview);
  const data = preview?.data;
  const total = data?.amounts.total;
  // The bar hides the form's own Cancel, so a new bill brings its own.
  const fresh = usePathname()?.endsWith('/new') === true;
  return (
    <Foot figures={typeof total === 'string' ? { total } : null} sub={data === undefined ? t(preview?.failed != null ? 'purchases.bill.worked.failed' : preview?.working === true ? 'purchases.bill.worked.working' : 'purchases.bill.foot.needs')
      : data.amounts.note !== null ? data.amounts.note : data.mismatch !== null ? t('purchases.bill.foot.differs') : data.beforeTds ? t('purchases.bill.foot.beforeTds') : '\u00a0'}>
      {fresh ? <Link className="bill-cancel" href="/purchases/bills">{t('kit.cancel')}</Link> : null}
      <SubmitButton>{submit}</SubmitButton>
    </Foot>
  );
}

export function LineWorked({ index }: { index: number }) {
  const preview = useContext(Preview);
  const a = preview?.data?.lines[preview.rows.indexOf(index)];
  if (a === undefined) return null;
  return (
    <p className="kit-field-hint">{a.lineTotal === null || a.reverseCharge !== null ? t('purchases.bill.worked.lineTaxable', { taxable: costWords(a.taxable) })
      : t('purchases.bill.worked.line', { taxable: costWords(a.taxable), total: costWords(a.lineTotal) })}</p>
  );
}
