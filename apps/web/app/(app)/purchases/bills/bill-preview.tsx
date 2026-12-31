'use client';
// What the bill form shows beside what's typed (RAD-277): the supplier's GSTIN on file, and the server's working of the
// lines (previewPurchaseBill) as they're filled in. Nothing is added up here.
import { getParty } from '@radcore/lib-accounts/contract';
import { previewPurchaseBill } from '@radcore/lib-purchasing/contract';
import { useFormContext, useWatch } from 'react-hook-form';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { useDebounced } from '../../sales/quick-bill/quick-bill-extras.tsx';
import { AmountsSummary } from '../../sales/shared.tsx';
import { costWords } from '../shared.tsx';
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
      {party === undefined ? null : <p className="kit-hint">{party.gstin === null ? t('purchases.bill.gstin.none') : t('purchases.bill.gstin.onFile', { gstin: party.gstin })}</p>}
      <p role="status" className="kit-field-error">{party === undefined || said === '' || said === (party.gstin ?? '') ? '' : t('purchases.bill.gstin.differs')}</p>
    </div>
  );
}

const lineShape = previewPurchaseBill.input.shape.lines.element;

/** The server's working of every item line, and which row of the form each answer is for; asked once each line has its
 * figures, and shared by the totals and the lines (one query key). */
function usePreview() {
  const { control } = useFormContext<BillInput>();
  const [supplierId, supplierInvoiceDate, lines] = useWatch({ control, name: ['supplierId', 'supplierInvoiceDate', 'lines'] });
  const rows: number[] = [];
  const sent = lines.flatMap((l: BillLineInput, i) => {
    if (l.kind === 'section' || l.kind === 'note') return [];
    rows.push(i);
    const parsed = lineShape.safeParse(l.kind === 'charge' ? { ...l, hsn: l.hsn.trim(), amount: l.amount.trim() } : { ...l, qty: l.qty.trim(), rate: l.rate.trim() });
    return parsed.success ? [parsed.data] : [];
  });
  const whole = previewPurchaseBill.input.safeParse({ supplierId, supplierInvoiceDate, lines: sent });
  const ready = sent.length === rows.length && whole.success;
  const settled = useDebounced(ready ? JSON.stringify(whole.data) : null, 600);
  const input = !ready || settled === null ? null : JSON.parse(settled) as NonNullable<typeof whole.data>;
  const read = useApiQuery(previewPurchaseBill, input as NonNullable<typeof input>, { enabled: input !== null });
  return { data: input === null ? undefined : read.data, failed: input !== null && read.error !== null, rows };
}

export function Worked() {
  const { data, failed } = usePreview();
  return (
    <section aria-labelledby="bill-worked">
      <h2 id="bill-worked">{t('purchases.bill.worked.title')}</h2>
      {data === undefined ? <p className="kit-hint">{t(failed ? 'purchases.bill.worked.failed' : 'purchases.bill.worked.needs')}</p> : (
        <>
          <AmountsSummary number={null} amounts={data.amounts} />
          {data.amounts.reverseCharge === null ? null
            : <p>{t('purchases.bill.col.rcm')}: {rcmTax({ reverseCharge: data.amounts.reverseCharge } as Parameters<typeof rcmTax>[0])}</p>}
        </>
      )}
    </section>
  );
}

export function LineWorked({ index }: { index: number }) {
  const { data, rows } = usePreview();
  const a = data?.lines[rows.indexOf(index)];
  if (a === undefined) return null;
  return (
    <p className="kit-hint">{a.lineTotal === null ? t('purchases.bill.worked.lineTaxable', { taxable: costWords(a.taxable) })
      : t('purchases.bill.worked.line', { taxable: costWords(a.taxable), total: costWords(a.lineTotal) })}</p>
  );
}
