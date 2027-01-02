'use client';
// The purchase bill draft form (RAD-143 on RAD-138's createPurchaseBill / updatePurchaseBill): the supplier's invoice as their
// bill says it, its file, and its lines. Goods lines are added a PO at a time: each of the PO's lines becomes one, at its PO rate
// until the bill says otherwise; once the goods are in, the receipt that brought them names its line. Charges (freight, packing,
// insurance) are their own lines with an HSN or SAC. The server works out the tax and the match; posting is on the bill's page.
import { listExpenseCategories, findParties } from '@radcore/lib-accounts/contract';
import { getGoodsReceipt, getPurchaseOrder, listGoodsReceipts, listPurchaseOrders } from '@radcore/lib-purchasing/contract';
import { purchaseBillFiles } from '@radcore/lib-platform/contract';
import { getJobWorkReceipt, listJobWorkReceipts } from '@radcore/lib-stock/contract';
import { useEffect, useId, useRef, useState } from 'react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { ActButton, Form, useBoxError, useFieldName } from '../../../../components/ui/form/form.tsx';
import { AddTextButtons } from '../../../../components/ui/record/inline-lines.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiList, useApiMutation, useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { BucketRefused, postToBucket } from '../../../../lib/files/post-to-bucket.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asPrice, asQuantity, asWritten } from '../../admin/decimal.ts';
import { supplierMasters } from '../../masters-create.tsx';
import { DocPicker, PickedField } from '../../sales/picked-field.tsx';
import { focusSoon, rowIssues, rowsAmong, TextRowFieldset } from '../../sales/text-rows.tsx';
import { priceText } from '../cost-text.ts';
import { PURCHASE_MESSAGES, ReadFailed } from '../shared.tsx';
import { BillFoot, GstinField, LineWorked, PreviewProvider, Worked } from './bill-preview.tsx';
import { billSchema, blankCharge, categoryChoices, type BillInput, type BillLineInput } from './bill-values.ts';

const useSuppliers = (query: string) => useApiSearch(findParties, query, { params: { filter: { buysFrom: true, active: true } } });
const CHARGE_KINDS = ['freight', 'packing', 'insurance', 'other'] as const;
type PoRow = { id: string; number: string | null; status: string; businessDate: string };
type ReceiptRow = { id: string; number: string | null; orderNumber: string | null; businessDate: string };
const receiptLabel = (r: ReceiptRow) => `${r.number ?? ''}, ${r.orderNumber ?? ''}`;

/** The supplier's bill itself: chosen, sent straight to the bucket, then checked by the server; the draft keeps its id. An
 * expense's form uses it too, with its own file kind and wording, so both forms hold the id as `fileId`. */
export function BillFile({ files = purchaseBillFiles, messages = PURCHASE_MESSAGES, label = t('purchases.bill.file'), hint = t('purchases.bill.file.hint') }: {
  files?: Pick<typeof purchaseBillFiles, 'startUpload' | 'confirmUpload'>; messages?: Partial<Record<string, string>>; label?: string; hint?: string;
}) {
  const inputId = useId();
  const { control, setValue } = useFormContext<{ fileId: string }>();
  const fileId = useWatch({ control, name: 'fileId' });
  const start = useApiMutation(files.startUpload);
  const confirm = useApiMutation(files.confirmUpload);
  const [state, setState] = useState<{ busy: boolean; problem: string }>({ busy: false, problem: '' });
  const { invalid, error } = useBoxError('fileId');
  // "Attach their bill" on the bill's page lands on this box (RAD-278); focusing it scrolls it into view. Looked at after the first
  // draw, and after Next's own scrolling: a cached bill draws the form before the address reads #attach.
  useEffect(() => {
    if (window.location.hash !== '#attach') return;
    const timer = setTimeout(() => document.getElementById(inputId)?.focus());
    return () => clearTimeout(timer);
  }, [inputId]);
  const add = async (file: File) => {
    setState({ busy: true, problem: '' });
    try {
      const { id, url, fields } = await start.submit({ filename: file.name, contentType: file.type });
      await postToBucket(url, fields, file);
      await confirm.submit({ id });
      setValue('fileId', id, { shouldDirty: true, shouldValidate: true });
      setState({ busy: false, problem: '' });
    } catch (e) {
      // not_pending here is the upload's own (sent already), not an approval's, so it isn't worded by `messages`.
      setState({ busy: false, problem: e instanceof BucketRefused ? t('purchases.bill.file.err.bucket')
        : e instanceof ApiError && e.code === 'not_pending' ? t('purchases.bill.file.err.sent')
        : e instanceof ApiError ? (messages[e.code] ?? e.envelope.issues[0]?.message ?? e.envelope.message) : t('purchases.bill.file.err.offline') });
    }
  };
  return (
    <div className="kit-field">
      <label htmlFor={inputId}>{label}</label>
      <p className="kit-hint">{fileId === '' ? hint : t('purchases.bill.file.ready')}</p>
      <input id={inputId} type="file" accept={files.startUpload.input.shape.contentType.options.join(',')} disabled={state.busy} {...invalid}
        onChange={(e) => { const f = e.currentTarget.files?.[0]; if (f !== undefined) void add(f); }} />
      {state.busy ? <p role="status">{t('purchases.bill.file.uploading')}</p> : null}
      {state.problem === '' ? null : <p role="alert" className="kit-form-alert">{state.problem}</p>}
      {error}
    </div>
  );
}

/** Adds one goods line for each line of a PO of the supplier's, placed or closed: a PO closes as soon as all its goods are in,
 * and one closed short usually has goods in to bill too, so both are offered (e2e-playwright and auditor-3 on #404). The server
 * holds each line to what came in (`over_received`). */
function AddFromPo({ onAdd }: { onAdd: (lines: BillLineInput[]) => void }) {
  const { control } = useFormContext<BillInput>();
  const supplierId = useWatch({ control, name: 'supplierId' });
  // Only to say that there is none: the picker searches the server for the one to add.
  const placed = useApiList(listPurchaseOrders, { filter: { supplierId, status: 'placed' } }, { limit: 1, enabled: supplierId !== '' });
  const closed = useApiList(listPurchaseOrders, { filter: { supplierId, status: 'closed' } }, { limit: 1, enabled: supplierId !== '' });
  const [picked, setPicked] = useState<PoRow | null>(null);
  const read = useApiQuery(getPurchaseOrder, { id: picked?.id ?? '' }, { enabled: picked !== null });
  const po = read.data;
  const usePos = (query: string) => {
    const open = useApiSearch(listPurchaseOrders, query, { params: { filter: { supplierId, status: 'placed' } } });
    const done = useApiSearch(listPurchaseOrders, query, { params: { filter: { supplierId, status: 'closed' } } });
    return { items: [...open.items, ...done.items] as PoRow[], isFetching: open.isFetching || done.isFetching, error: open.error ?? done.error };
  };
  // Another supplier's POs aren't offered, so a PO picked for the last one goes.
  const seen = useRef(supplierId);
  useEffect(() => { if (seen.current !== supplierId) { seen.current = supplierId; setPicked(null); } }, [supplierId]);
  if (supplierId === '') return <p>{t('purchases.bill.pickSupplierFirst')}</p>;
  // As a line of text: at 320 px a select option would cut it off.
  if (placed.items.length + closed.items.length === 0) {
    if ((placed.error ?? closed.error) !== null) return <ReadFailed message={t('purchases.bill.noPos.failed')} retry={() => { placed.refetch(); closed.refetch(); }} />;
    return <p>{placed.isPending || closed.isPending ? t('loading') : t('purchases.bill.noPos')}</p>;
  }
  return (
    <div className="admin-toolbar">
      <DocPicker label={t('purchases.bill.fromPo')} hint={t('purchases.pick.hint')} value={picked} onChange={setPicked} useSearch={usePos}
        optionLabel={(p) => (p.status === 'closed' ? t('purchases.bill.poClosed', { number: p.number ?? '' }) : p.number ?? '')} />
      <ActButton missing={picked === null ? t('kit.form.pickFirst', { what: t('purchases.bill.fromPo') }) : undefined} read={{ picked: picked?.id ?? '', query: read }}
        onClick={() => { if (po !== undefined) { onAdd(rowsAmong(po.lines, po.texts, (l): BillLineInput => ({ kind: 'goods', label: `${l.name} (${l.sku}), ${po.number ?? ''}`,
          poLineId: l.id, receiptId: '', receiptLineId: '', qty: '', rate: priceText(l.rate) }))); setPicked(null); } }}>
        {t('purchases.bill.addPoLines')}
      </ActButton>
    </div>
  );
}

/** Adds a job worker's charges (#408): the lines of one of their posted job-work receipts that made goods, each at its charge
 * rate until the bill says otherwise. Lines already on the bill aren't offered again. The SAC is the bill's to give. */
function AddFromJobWork({ onAdd }: { onAdd: (lines: BillLineInput[]) => void }) {
  const { control } = useFormContext<BillInput>();
  const supplierId = useWatch({ control, name: 'supplierId' });
  const onBill = useWatch({ control, name: 'lines' }).flatMap((l) => (l.kind === 'job_work' ? [l.jobWorkReceiptLineId] : []));
  // shortcut: the job worker's 50 newest posted receipts; a search is owed past that. Read under stock:read, so a bill writer
  // without it sees none here.
  const receipts = useApiList(listJobWorkReceipts, { filter: { partyId: supplierId, status: 'posted' } }, { limit: 50, enabled: supplierId !== '' });
  const [receiptId, setReceiptId] = useState('');
  const read = useApiQuery(getJobWorkReceipt, { id: receiptId }, { enabled: receiptId !== '' });
  const receipt = read.data;
  const seen = useRef(supplierId);
  useEffect(() => { if (seen.current !== supplierId) { seen.current = supplierId; setReceiptId(''); } }, [supplierId]);
  const selectId = useId();
  if (supplierId === '' || receipts.items.length === 0) return null;
  const made = (receipt?.lines ?? []).filter((l) => l.made !== null && !onBill.includes(l.id));
  return (
    <div className="admin-toolbar">
      <label htmlFor={selectId}>{t('purchases.bill.fromJobWork')}</label>
      <select id={selectId} className="kit-select" value={receiptId} onChange={(e) => setReceiptId(e.currentTarget.value)}>
        <option value="">{t('purchases.bill.pickJobWork')}</option>
        {receipts.items.map((r) => <option key={r.id} value={r.id}>{r.number}, {r.challanNumber}</option>)}
      </select>
      {receipt !== undefined && made.length === 0 ? <p>{t('purchases.bill.jobWorkNothing')}</p> : null}
      <ActButton read={{ picked: receiptId, query: read }}
        missing={receiptId === '' ? t('kit.form.pickFirst', { what: t('purchases.bill.fromJobWork') }) : receipt !== undefined && made.length === 0 ? t('purchases.bill.jobWorkNothing') : undefined}
        onClick={() => { if (receipt !== undefined) { onAdd(made.flatMap((l) => (l.made === null ? [] : [{ kind: 'job_work' as const,
          label: `${l.made.name} (${l.made.sku}), ${receipt.number}`, jobWorkReceiptLineId: l.id, qty: asWritten(l.made.qty),
          rate: asPrice(l.made.chargeRate), hsn: '' }]))); setReceiptId(''); } }}>
        {t('purchases.bill.addJobWork')}
      </ActButton>
    </div>
  );
}

/** The receipt line for this goods line: pick the receipt that brought the goods, and its line for this PO line is found. */
function ReceiptPick({ index }: { index: number }) {
  const { control, setValue, clearErrors } = useFormContext<BillInput>();
  const supplierId = useWatch({ control, name: 'supplierId' });
  const receiptId = useWatch({ control, name: `lines.${index}.receiptId` }) as string;
  const receiptLineId = useWatch({ control, name: `lines.${index}.receiptLineId` }) as string;
  const poLineId = useWatch({ control, name: `lines.${index}.poLineId` }) as string;
  const useReceipts = (query: string) => useApiSearch(listGoodsReceipts, query, { params: { filter: { supplierId, status: 'posted' } } });
  const name = `lines.${index}.receiptId` as const;
  useFieldName(name);
  const { message } = useBoxError(name);
  const read = useApiQuery(getGoodsReceipt, { id: receiptId }, { enabled: receiptId !== '' });
  const receipt = read.data;
  const found = receipt?.lines.find((l) => l.orderLineId === poLineId);
  // The box names the picked row while its receipt loads.
  const [row, setRow] = useState<ReceiptRow | null>(null);
  // The last receipt's line goes at once: its read may be slow or fail, and a save must never send another receipt's line.
  const choose = (r: ReceiptRow) => {
    if (r.id === receiptId) return;
    setRow(r);
    setValue(`lines.${index}.receiptLineId`, '', { shouldDirty: true });
    setValue(name, r.id, { shouldDirty: true });
  };
  useEffect(() => {
    if (receipt !== undefined) setValue(`lines.${index}.receiptLineId`, found?.id ?? '', { shouldDirty: true });
    if (found !== undefined) clearErrors(`lines.${index}.receiptId`);
  }, [receipt, found, index, setValue, clearErrors]);
  // Picking "not in yet" after a receipt clears its line; a saved draft's own line stays until another receipt is picked.
  const picked = useRef(receiptId);
  useEffect(() => {
    if (picked.current !== '' && receiptId === '') setValue(`lines.${index}.receiptLineId`, '', { shouldDirty: true });
    picked.current = receiptId;
  }, [receiptId, index, setValue]);
  return (
    <>
      <DocPicker<ReceiptRow> label={t('purchases.bill.receipt')} hint={t('purchases.bill.receipt.hint')} invalid={message}
        value={receiptId === '' ? null : row?.id === receiptId ? row : receipt ?? null} onChange={choose} useSearch={useReceipts} optionLabel={receiptLabel} />
      {receipt === undefined && read.error !== null ? <ReadFailed message={t('purchases.pick.receiptFailed')} retry={() => void read.refetch()} focus={() => focusSoon(`[data-row="${index}"] input`)} /> : null}
      {receiptId !== '' ? <button type="button" className="kit-button" onClick={() => { setValue(name, '', { shouldDirty: true }); clearErrors(name); focusSoon(`[data-row="${index}"] input`); }}>{t('purchases.bill.receipt.none')}</button>
        : receiptLineId !== '' ? <p className="kit-hint">{t('purchases.bill.receipt.saved')}</p> : null}
      {receipt !== undefined && found === undefined ? <p role="alert" className="kit-form-alert">{t('purchases.bill.receipt.noLine')}</p> : null}
      {found === undefined || found.accepted === null ? null
        : <p className="kit-hint">{t('purchases.bill.receipt.accepted', { qty: asQuantity(found.accepted), rate: priceText(found.rate) })}</p>}
    </>
  );
}

/** A charge's expense category and the account it posts to, from the categories (expenses:read): only switched-on ones, and
 * only the chosen category's accounts. A new category empties the account, which may not be one of its own. */
function ChargeCategory({ index }: { index: number }) {
  const { control, setValue } = useFormContext<BillInput>();
  const categoryId = useWatch({ control, name: `lines.${index}.expenseCategoryId` });
  const seen = useRef(categoryId);
  useEffect(() => {
    if (seen.current === categoryId) return;
    seen.current = categoryId;
    setValue(`lines.${index}.expenseAccountId`, '');
  }, [categoryId, index, setValue]);
  const may = useMe().permissions.includes('expenses:read');
  const q = useApiQuery(listExpenseCategories, {}, { enabled: may });
  if (!may || q.error !== null) return <p className="kit-hint">{t('purchases.bill.category.hidden')}</p>;
  // Drawn only once the categories are in: a select drawn with "None" alone can't show a saved draft's category, and
  // would save it unseen (e2e-playwright on #450).
  const choices = categoryChoices(q.data?.items, categoryId);
  if (choices === null) return <p>{t('loading')}</p>;
  const chosen = q.data?.items.find((c) => c.id === categoryId);
  return (
    <>
      <SelectField name={`lines.${index}.expenseCategoryId`} label={t('purchases.bill.category')} hint={t('purchases.bill.category.hint')}
        options={[{ value: '', label: t('purchases.bill.category.none') }, ...choices]} />
      {chosen === undefined ? null : (
        <SelectField name={`lines.${index}.expenseAccountId`} label={t('purchases.bill.expenseAccount')} placeholder={t('purchases.bill.expenseAccount.pick')}
          options={chosen.accounts.map((a) => ({ value: a.id, label: a.name }))} />
      )}
    </>
  );
}

function Lines() {
  const { control, getValues } = useFormContext<BillInput>();
  const { fields, append, remove, replace, move } = useFieldArray({ control, name: 'lines' });
  const rows = useWatch({ control, name: 'lines' });
  const isText = (i: number) => rows[i]?.kind === 'section' || rows[i]?.kind === 'note';
  // A line's number counts the lines before it, not the texts; a text's counts those of its own kind.
  const numberOf = (i: number) => String(rows.slice(0, i + 1).filter((r) => (isText(i) ? r.kind === rows[i]?.kind : r.kind !== 'section' && r.kind !== 'note')).length);
  const removeAt = (i: number) => { remove(i); focusSoon(fields.length < 2 ? '[data-add]' : `[data-row="${Math.min(i, fields.length - 2)}"]`); };
  // Another supplier's POs can't be on this bill, so changing the supplier drops its goods lines; charges stay. Not on the first
  // render, so a saved draft keeps its own (auditor-3 on #404).
  const supplierId = useWatch({ control, name: 'supplierId' });
  const seen = useRef(supplierId);
  useEffect(() => {
    if (seen.current === supplierId) return;
    seen.current = supplierId;
    replace(getValues('lines').filter((l) => l.kind === 'charge' || l.kind === 'section' || l.kind === 'note'));
  }, [supplierId, replace, getValues]);
  const kinds = CHARGE_KINDS.map((k) => ({ value: k, label: t(`purchases.bill.charge.${k}`) }));
  return (
    <>
      <AddFromPo onAdd={(ls) => append(ls)} />
      <AddFromJobWork onAdd={(ls) => append(ls)} />
      {fields.map((f, i) => (f.kind === 'section' || f.kind === 'note' ? (
        <TextRowFieldset key={f.id} name="lines" i={i} kind={f.kind} n={numberOf(i)} count={fields.length} move={move} removeAt={removeAt} />
      ) : (
        <fieldset key={f.id} data-row={i} tabIndex={-1}>
          {f.kind === 'goods' ? (
            <>
              <legend>{t('purchases.bill.goodsLine', { n: numberOf(i), label: f.label })}</legend>
              <ReceiptPick index={i} />
              <TextField name={`lines.${i}.qty`} label={t('purchases.bill.col.qty')} inputMode="decimal" autoComplete="off" />
              <TextField name={`lines.${i}.rate`} label={t('purchases.bill.col.rate')} hint={t('purchases.bill.rate.hint')} inputMode="decimal" autoComplete="off" />
            </>
          ) : f.kind === 'job_work' ? (
            <>
              <legend>{t('purchases.bill.jobWorkLine', { n: numberOf(i), label: f.label })}</legend>
              <TextField name={`lines.${i}.qty`} label={t('purchases.bill.col.qty')} inputMode="decimal" autoComplete="off" />
              <TextField name={`lines.${i}.rate`} label={t('purchases.bill.col.rate')} hint={t('purchases.bill.jobWorkRate.hint')} inputMode="decimal" autoComplete="off" />
              <TextField name={`lines.${i}.hsn`} label={t('purchases.bill.sac')} inputMode="numeric" autoComplete="off" />
            </>
          ) : (
            <>
              <legend>{t('purchases.bill.chargeLine', { n: numberOf(i) })}</legend>
              <SelectField name={`lines.${i}.charge`} label={t('purchases.bill.col.charge')} options={kinds} />
              <TextField name={`lines.${i}.description`} label={t('purchases.bill.chargeDescription')} autoComplete="off" />
              <TextField name={`lines.${i}.hsn`} label={t('purchases.bill.col.hsn')} inputMode="numeric" autoComplete="off" />
              <TextField name={`lines.${i}.amount`} label={t('purchases.bill.chargeAmount')} inputMode="decimal" autoComplete="off" />
              <ChargeCategory index={i} />
            </>
          )}
          <LineWorked index={i} />
          <button type="button" className="kit-button" onClick={() => removeAt(i)}>{t('purchases.bill.removeLine', { n: numberOf(i) })}</button>
        </fieldset>
      )))}
      <div className="record-add">
        {fields.length < 250 ? <button type="button" className="kit-button" onClick={() => append(blankCharge())}>{t('purchases.bill.addCharge')}</button> : null}
        <AddTextButtons onSection={() => append({ kind: 'section', text: '' })} onNote={() => append({ kind: 'note', text: '' })} />
      </div>
    </>
  );
}

export function BillForm({ labelledBy, initial, supplier, submit, onSubmit }: {
  labelledBy: string; initial: BillInput; supplier?: { id: string; name: string }; submit: string;
  onSubmit: (v: import('zod').output<typeof billSchema>) => Promise<void>;
}) {
  return (
    <Form aria-labelledby={labelledBy} schema={billSchema} saved={false} messages={PURCHASE_MESSAGES} defaultValues={initial} onSubmit={onSubmit}
      mapIssues={(issues, v) => rowIssues(issues, v.lines)}>
      <PreviewProvider>
      <PickedField name="supplierId" label={t('purchases.order.supplier')} initial={supplier ?? null} useSearch={useSuppliers} optionLabel={(p) => p.name} masters={supplierMasters} />
      <TextField name="supplierInvoiceNumber" label={t('purchases.bill.invoiceNumber')} hint={t('purchases.bill.invoiceNumber.hint')} autoComplete="off" />
      <TextField name="supplierInvoiceDate" label={t('purchases.bill.invoiceDate')} type="date" />
      <TextField name="businessDate" label={t('purchases.bill.date')} hint={t('purchases.bill.date.hint')} type="date" />
      <GstinField />
      <TextField name="statedTotal" label={t('purchases.bill.statedTotal')} hint={t('purchases.bill.statedTotal.hint')} inputMode="decimal" autoComplete="off" />
      <Worked />
      <BillFile />
      <TextAreaField name="notes" label={t('purchases.order.notes')} />
      <Lines />
      <BillFoot submit={submit} />
      </PreviewProvider>
    </Form>
  );
}
