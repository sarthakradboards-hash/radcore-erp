'use client';
// A new stock transfer (RAD-144 on RAD-141's contracts): from one place to another, with a reason, its goods picked from what's
// on hand at the place they leave, by batch and serial, with the delivery form's picker (ui-2's StockPick reads the place as
// `locationId`, so the form keeps the source under that name and sends it as `fromId`). It posts at once and takes its
// number; one into a franchisee's place, while that needs approval, is kept and sent for approval instead. The server
// refuses the same place twice, rejects to a sellable place (QC's), and job work places (a challan's).
// `?reinspect=<rejects place>&item=` is that QC step (RAD-278): from a rejects place only, saying the condition found.
import { indiaDate } from '@radcore/lib-common';
import { createStockTransfer, getItem, listItems, listLocations, listStockOnHand, listStockTransfers, requalifyStockTransfer, stockTransferApproval } from '@radcore/lib-stock/contract';
import { useSearchParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useLayoutEffect, useRef } from 'react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { SelectField, TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiList, useApiMutation, useApiQuery, useApiSearch } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { StockPick, unitsAsSerials } from '../../../sales/deliveries/stock-pick.tsx';
import { PickedField } from '../../../sales/picked-field.tsx';
import { PlaceField, STOCK_MESSAGES } from '../../shared.tsx';
import { MaySave } from '../../../may-save.tsx';

const shape = createStockTransfer.input.shape;
const line = z.object({ itemId: z.string().min(1, t('stock.line.pick')), qty: z.string(), pick: z.record(z.string(), z.string()), serials: z.array(z.string()) })
  .transform((l, ctx) => {
    const batches = Object.entries(l.pick).filter(([, qty]) => qty.trim() !== '').map(([key, qty]) => ({ batchId: key === 'unknown' ? null : key, qty: qty.trim() }));
    if (batches.length === 0) {
      ctx.addIssue({ code: 'custom', message: t('stock.adjustment.err.pick'), path: ['qty'] });
      return z.NEVER;
    }
    return { itemId: l.itemId, qty: l.qty.trim(), batches, serials: l.serials };
  }).pipe(shape.lines.element);
const transferSchema = z.object({
  locationId: z.string().min(1, t('stock.transfer.from.pick')).pipe(shape.fromId),
  toId: z.string().min(1, t('stock.transfer.to.pick')).pipe(shape.toId),
  businessDate: shape.businessDate, reason: shape.reason,
  lines: z.array(line).min(1, t('stock.lines.min')).max(200, t('stock.lines.max')),
});
const reinspectSchema = transferSchema.extend({ condition: z.string().min(1, t('stock.reinspect.condition.pick')).pipe(requalifyStockTransfer.input.shape.condition) });
type TransferInput = z.input<typeof transferSchema>;
const blankLine = (itemId = ''): TransferInput['lines'][number] => ({ itemId, qty: '', pick: {}, serials: [] });

const useItems = (query: string) => useApiSearch(listItems, query, { params: { filter: { active: true } } });

function LineFields({ index, onSplit }: { index: number; onSplit: () => void }) {
  const { control, setValue } = useFormContext<TransferInput>();
  const itemId = useWatch({ control, name: `lines.${index}.itemId` });
  const from = useWatch({ control, name: 'locationId' });
  // A new item or From place leaves none of the old picks or serials (auditor-3 on #375, as adjustment-form.tsx): not on
  // the first render, so an edited draft keeps what was saved; every line watches From, so changing it resets them all.
  // Before StockPick's own effects, which fill the boxes again from what is read.
  const seen = useRef({ itemId, from });
  useLayoutEffect(() => {
    if (seen.current.itemId === itemId && seen.current.from === from) return;
    seen.current = { itemId, from };
    setValue(`lines.${index}.pick`, {});
    setValue(`lines.${index}.serials`, []);
  }, [itemId, from, index, setValue]);
  const item = useApiQuery(getItem, { id: itemId }, { enabled: itemId !== '' }).data ?? null;
  return (
    <>
      <PickedField name={`lines.${index}.itemId`} label={t('stock.line.item')} hint={t('stock.line.item.hint')} initial={item}
        useSearch={useItems} optionLabel={(i) => i.name} optionDetail={(i) => i.sku} />
      <TextField name={`lines.${index}.qty`} label={t('stock.transfer.qty')} inputMode="decimal" autoComplete="off" />
      {itemId === '' ? null : from === '' ? <p>{t('stock.transfer.pickFrom')}</p> : <StockPick index={index} itemId={itemId} fill onSplit={onSplit} />}
    </>
  );
}

function Lines() {
  const { control, getValues } = useFormContext<TransferInput>();
  const { fields, append, remove } = useFieldArray({ control, name: 'lines' });
  return (
    <>
      {fields.map((f, i) => (
        <fieldset key={f.id}>
          <legend>{t('stock.line', { n: String(i + 1) })}</legend>
          <LineFields index={i} onSplit={() => append(blankLine(getValues(`lines.${i}.itemId`)))} />
          {fields.length > 1 ? <button type="button" className="kit-button" onClick={() => remove(i)}>{t('stock.line.remove', { n: String(i + 1) })}</button> : null}
        </fieldset>
      ))}
      {fields.length < 200 ? <button type="button" className="kit-button" onClick={() => append(blankLine())}>{t('stock.line.add')}</button> : null}
    </>
  );
}

function Places({ rejects, why }: { rejects: readonly { value: string; label: string }[] | null; why: string | undefined }) {
  return (
    <>
      {rejects === null ? <PlaceField name="locationId" label={t('stock.transfer.from')} />
        : <SelectField name="locationId" label={t('stock.transfer.from')} placeholder={t('stock.reinspect.from.pick')} options={rejects} hint={why} />}
      <PlaceField name="toId" label={t('stock.transfer.to')} />
    </>
  );
}

export default function NewStockTransferPage() {
  const router = useRouter();
  const create = useApiMutation(createStockTransfer, { invalidates: [listStockTransfers, stockTransferApproval.listPending] });
  const requalify = useApiMutation(requalifyStockTransfer, { invalidates: [listStockTransfers, listStockOnHand] });
  const params = useSearchParams();
  const from = params.get('reinspect');
  const reinspect = from !== null;
  const places = useApiList(listLocations, { filter: { status: 'active', kind: 'rejected' } }, { limit: 200, enabled: reinspect });
  const rejects = reinspect ? places.items.map((l) => ({ value: l.id, label: l.name })) : null;
  const title = t(reinspect ? 'stock.reinspect.title' : 'stock.transfer.new.title');
  // A select loses its value if its options arrive after it, so the form waits for the places.
  if (reinspect && places.isPending) return <p>{t('loading')}</p>;
  return (
    <MaySave by={reinspect ? requalifyStockTransfer : createStockTransfer}>
      <h1 id="new-transfer">{title}</h1>
      <Form aria-labelledby="new-transfer" schema={reinspect ? reinspectSchema : transferSchema} saved={false} messages={STOCK_MESSAGES} mapIssues={unitsAsSerials}
        defaultValues={{ locationId: from ?? '', toId: '', businessDate: indiaDate(new Date()), reason: '', lines: [blankLine(params.get('item') ?? '')],
          ...(reinspect ? { condition: '' } : {}) }}
        onSubmit={async (values) => {
          const { locationId, ...v } = values;
          const r = 'condition' in v ? await requalify.submit({ fromId: locationId, ...v as z.output<typeof reinspectSchema> })
            : await create.submit({ fromId: locationId, ...v });
          later(r.number === null ? t('stock.transfer.waiting') : t('stock.transfer.posted', { number: r.number }));
          router.push(`/stock/transfers/${r.id}`);
        }}>
        <Places rejects={rejects} why={places.error !== null ? t('stock.reinspect.from.unread') : rejects?.length === 0 ? t('stock.reinspect.from.none') : undefined} />
        {reinspect ? <SelectField name="condition" label={t('stock.reinspect.condition')} placeholder={t('stock.reinspect.condition.pick')}
          options={(['used', 'new'] as const).map((value) => ({ value, label: t(`stock.adjustment.condition.${value}`) }))} /> : null}
        <TextField name="businessDate" label={t('stock.date')} type="date" />
        <TextAreaField name="reason" label={t('stock.reason')} hint={t('stock.reason.hint')} />
        <Lines />
        <SubmitButton>{t(reinspect ? 'stock.reinspect.save' : 'stock.transfer.save')}</SubmitButton>
      </Form>
    </MaySave>
  );
}
