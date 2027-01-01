'use client';
// A supplier's credits not used (a return's, a credit note's, an advance from Vyapar), each applied to one open bill at a
// time, and the applications made, each undone whole (RAD-275). payments:write, and not while amounts are hidden; how much
// and which dates are allowed are the server's to say.
import { applyCreditContract, getToPay, listToPay, ageingContract, getExpense, listExpenses, reverseCreditApplicationContract } from '@radcore/lib-accounts/contract';
import { dec, formatDate, formatMoney, indiaDate, type Out } from '@radcore/lib-common';
import { getPurchaseBill, listPurchaseBills } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { showCost, toHeading } from '../../../purchases/shared.tsx';
import { documentHref } from '../../collect/document-href.ts';
import { ReverseApplication } from '../../payments/[id]/payment-actions.tsx';
import { SUPPLIER_MESSAGES } from '../../payments/allocate-form.tsx';

type Supplier = Out<typeof getToPay>;
type Credit = Supplier['credits'][number];

// A refusal here is about a credit, not a receipt or a payment.
const CREDIT_MESSAGES = { ...SUPPLIER_MESSAGES, date_before_source: t('books.toPay.err.date_before_source'),
  document_not_posted: t('books.toPay.err.document_not_posted'), party_mismatch: t('books.toPay.err.party_mismatch'),
  side_mismatch: t('books.toPay.err.side_mismatch'), not_allocatable: t('books.toPay.err.not_allocatable') };

const refresh = [getToPay, listToPay, ageingContract, getPurchaseBill, listPurchaseBills, getExpense, listExpenses] as const;

const doc = (table: string, id: string, number: string | null, entryNumber: string) => {
  const href = number === null ? null : documentHref(table, id);
  return href === null ? number ?? entryNumber : <Link href={href}>{number}</Link>;
};

/** A credit's name, a return's linked to its page for someone who may open it. */
function CreditName({ table, id, name }: { table: string; id: string; name: string }) {
  const may = useMe().permissions.includes('purchasing:read');
  return table === 'supplier_returns' && may ? <Link href={`/purchases/returns/${id}`}>{name}</Link> : name;
}

/** The bill, repeated whole under its box (a box cuts a long name off), and the amount, which starts at the smaller of what's left of the credit and what's open on the chosen bill. */
function BillAndAmount({ left, bills }: { left: string; bills: Supplier['bills'] }) {
  const { control, setValue } = useFormContext<{ bill: string; amount: string }>();
  const bill = useWatch({ control, name: 'bill' });
  useEffect(() => {
    const open = bills.find((b) => `${b.table}:${b.id}` === bill)?.open;
    if (typeof open === 'string') setValue('amount', dec(open).lt(dec(left)) ? open : left);
  }, [bill, bills, left, setValue]);
  const options = bills.map((b) => ({ value: `${b.table}:${b.id}`,
    label: `${b.number ?? b.entryNumber} (${t('books.pay.allocate.due')} ${formatDate(b.due)}, ${t('books.pay.allocate.open')} ${formatMoney(typeof b.open === 'string' ? b.open : '0')})` }));
  return (
    <>
      <SelectField name="bill" label={t('books.toPay.credit.col.bill')} hint={options.find((o) => o.value === bill)?.label} options={options} />
      <TextField name="amount" label={t('books.pay.amount')} inputMode="decimal" autoComplete="off" />
    </>
  );
}

function Apply({ credit, left, bills: offered, onClose }: { credit: Credit; left: string; bills: Supplier['bills']; onClose: () => void }) {
  // As they were when it opened: a refresh mustn't refill over a typed amount.
  const [bills] = useState(offered);
  const apply = useApiMutation(applyCreditContract, { invalidates: refresh });
  const first = bills[0];
  return (
    <FormDialog onOpenChange={(open) => { if (!open) onClose(); }} title={t('books.toPay.apply.title', { credit: credit.number ?? credit.entryNumber })}
      description={t('books.toPay.apply.body', { left: formatMoney(left) })} schema={applySchema}
      defaultValues={{ bill: first === undefined ? '' : `${first.table}:${first.id}`, amount: '', businessDate: indiaDate(new Date()) }}
      messages={CREDIT_MESSAGES} cancel={t('books.pay.close')} action={t('books.toPay.apply.save')}
      onSubmit={async ({ bill, ...v }) => {
        const [documentTable = '', documentId = ''] = bill.split(':');
        await apply.submit({ creditTable: credit.table, creditId: credit.id, documentTable, documentId, ...v });
        onClose();
        later(t('books.toPay.apply.done'));
        // Used up, or nothing left to put it on: the button that opened this goes, so the heading takes the keyboard.
        const owed = bills.find((b) => `${b.table}:${b.id}` === bill)?.open;
        if (dec(v.amount).gte(dec(left)) || (bills.length === 1 && typeof owed === 'string' && dec(v.amount).gte(dec(owed)))) toHeading();
      }}>
      <BillAndAmount left={left} bills={bills} />
      <TextField name="businessDate" label={t('books.pay.allocate.date')} type="date" />
    </FormDialog>
  );
}

const applySchema = z.object({ bill: z.string(), amount: applyCreditContract.input.shape.amount, businessDate: applyCreditContract.input.shape.businessDate });

export function Credits({ supplier }: { supplier: Supplier }) {
  const may = useMe().permissions.includes('payments:write');
  const [applying, setApplying] = useState<Credit | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const creditsId = useId();
  const appliedId = useId();
  return (
    <>
      {applying === null || typeof applying.left !== 'string' ? null
        : <Apply credit={applying} left={applying.left} bills={supplier.bills} onClose={() => setApplying(null)} />}
      {undoing === null ? null : <ReverseApplication allocationId={undoing} contract={reverseCreditApplicationContract}
        invalidates={refresh} body={t('books.toPay.undo.body')} messages={CREDIT_MESSAGES}
        after={toHeading} onClose={() => setUndoing(null)} />}
      {supplier.credits.length === 0 ? null : (
        <div className="kit-table">
          <h2 id={creditsId}>{t('books.toPay.credits')}</h2>
          <div className="kit-table-scroll" role="region" aria-labelledby={creditsId} tabIndex={0}>
            <table className="to-pay-credits">
              <thead>
                <tr>
                  <th scope="col">{t('books.toPay.credit.col.credit')}</th>
                  <th scope="col">{t('books.collect.bills.col.date')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.bills.col.amount')}</th>
                  <th scope="col" className="kit-numeric">{t('books.toPay.credit.col.left')}</th>
                  <th scope="col" className="kit-numeric">{t('books.toPay.credit.col.action')}</th>
                  <th scope="col">{t('books.toPay.col.details')}</th>
                </tr>
              </thead>
              <tbody>
                {supplier.credits.map((c) => (
                  <tr key={`${c.table}:${c.id}`}>
                    <td>{t(`books.toPay.credit.${c.table}`)} <CreditName table={c.table} id={c.id} name={c.number ?? c.entryNumber} /></td>
                    <td data-wide className="kit-date">{formatDate(c.date)}</td>
                    <td data-wide className="kit-numeric">{showCost(c.amount)}</td>
                    <td className="kit-numeric to-pay-figure">{showCost(c.left)}</td>
                    <td className="kit-numeric">
                      {!may || typeof c.left !== 'string' || supplier.bills.length === 0 ? null : (
                        <button type="button" className="kit-button" aria-label={t('books.toPay.apply.for', { credit: c.number ?? c.entryNumber })}
                          onClick={() => setApplying(c)}>{t('books.toPay.apply')}</button>
                      )}
                    </td>
                    <td>
                      <span className="to-pay-line">
                        <span>{t('books.collect.bills.col.date')} {formatDate(c.date)}</span> · <span>{t('books.collect.bills.col.amount')} {showCost(c.amount)}</span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {supplier.applied.length === 0 ? null : (
        <div className="kit-table">
          <h2 id={appliedId}>{t('books.toPay.applied')}</h2>
          <div className="kit-table-scroll" role="region" aria-labelledby={appliedId} tabIndex={0}>
            <table className="to-pay-credits">
              <thead>
                <tr>
                  <th scope="col">{t('books.toPay.credit.col.credit')}</th>
                  <th scope="col">{t('books.toPay.credit.col.bill')}</th>
                  <th scope="col">{t('books.collect.bills.col.date')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.bills.col.amount')}</th>
                  <th scope="col" className="kit-numeric">{t('books.toPay.credit.col.action')}</th>
                  <th scope="col">{t('books.toPay.col.details')}</th>
                </tr>
              </thead>
              <tbody>
                {supplier.applied.map((a) => (
                  <tr key={a.id}>
                    <td><CreditName table={a.creditTable} id={a.creditId} name={a.creditNumber ?? a.creditEntryNumber} /></td>
                    <td data-wide>{doc(a.documentTable, a.documentId, a.documentNumber, a.documentEntryNumber)}</td>
                    <td data-wide className="kit-date">{formatDate(a.date)}</td>
                    <td data-wide className="kit-numeric">{showCost(a.amount)}</td>
                    <td className="kit-numeric">
                      {!may || typeof a.amount !== 'string' ? null : (
                        <button type="button" className="kit-button" onClick={() => setUndoing(a.id)}
                          aria-label={t('books.toPay.undo.for', { amount: formatMoney(a.amount), bill: a.documentNumber ?? a.documentEntryNumber })}>
                          {t('books.toPay.undo')}</button>
                      )}
                    </td>
                    <td>
                      <span className="to-pay-line">
                        <span className="to-pay-bill">{t('books.toPay.credit.col.bill')} {doc(a.documentTable, a.documentId, a.documentNumber, a.documentEntryNumber)}</span>
                        {' · '}<span>{t('books.collect.bills.col.date')} {formatDate(a.date)}</span> · <span>{t('books.collect.bills.col.amount')} {showCost(a.amount)}</span>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
