'use client';
// The month's credit reversals (4(B)(2)) and reclaims (4(D)(1)) (RAD-169 on RAD-155's /gst/adjustments; ADR-010 §6):
// the list under gst:returns, adding and removing under gst:file. The 3B above is re-read after either.
import { formatMoney } from '@radcore/lib-common';
import { addGstAdjustment, listGstAdjustments, removeGstAdjustment } from '@radcore/lib-accounts/contract';
import { getGstr3b } from '@radcore/lib-gst/contract';
import { useId, useRef, useState, type RefObject } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { announce } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { Loaded, ReportTable } from '../../reports/report-frame.tsx';
import { ADD_MESSAGES, adjustmentSchema, newAdjustment, REMOVE_MESSAGES, type Adjustment } from './adjustment-values.ts';
import { HEADS } from './gstr3b-rows.ts';
import { monthText } from '../../../../../lib/month.ts';

const invalidates = [listGstAdjustments, getGstr3b];

function AddForm({ month }: { month: string }) {
  const headingId = useId();
  // The fresh form replaces the pressed button, so focus goes to the heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const save = useApiMutation(addGstAdjustment, { invalidates });
  const [made, setMade] = useState(0);
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} ref={heading} tabIndex={-1}>{t('gst.adj.add', { month: monthText(month) })}</h3>
      <Form key={made} aria-labelledby={headingId} schema={adjustmentSchema} saved={false} messages={ADD_MESSAGES}
        defaultValues={newAdjustment()}
        onSubmit={async (v) => {
          await save.submit({ month, ...v });
          setMade((n) => n + 1);
          setTimeout(() => { heading.current?.focus(); announce(t('gst.adj.added', { month: monthText(month) })); }, 0);
        }}>
        <SelectField name="kind" label={t('gst.adj.kind')}
          options={(['reversal', 'reclaim'] as const).map((k) => ({ value: k, label: t(`gst.adj.kind.${k}`) }))} />
        {HEADS.map((h) => <TextField key={h} name={h} label={t(`gst.r1.col.${h}`)} hint={t('gst.pay.head.hint')} inputMode="decimal" autoComplete="off" />)}
        <TextField name="reason" label={t('books.reason')} autoComplete="off" />
        <SubmitButton>{t('gst.adj.add.submit')}</SubmitButton>
      </Form>
    </section>
  );
}

function RemoveDialog({ row, number, onClose, after }: {
  row: Adjustment; number: number; onClose: () => void; after: RefObject<HTMLHeadingElement | null>;
}) {
  const remove = useApiMutation(removeGstAdjustment, { invalidates });
  const removed = useRef(false);
  return (
    <ConfirmDialog open messages={REMOVE_MESSAGES} title={t('gst.adj.remove.title', { n: String(number) })}
      body={t('gst.adj.remove.body')} action={t('gst.adj.remove')} keep done={t('gst.adj.removed')}
      onOpenChange={(open) => {
        if (open) return;
        onClose();
        // The row and its button are gone, so focus goes to the section's heading rather than the body.
        if (removed.current) setTimeout(() => after.current?.focus(), 0);
      }}
      onConfirm={async () => {
        await remove.submit({ id: row.id });
        removed.current = true;
      }} />
  );
}

export function Adjustments({ month }: { month: string }) {
  const mayFile = useMe().permissions.includes('gst:file');
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const q = useApiQuery(listGstAdjustments, { month });
  const [removing, setRemoving] = useState<{ row: Adjustment; number: number } | null>(null);
  const cols = [{ label: t('gst.adj.col.n') }, { label: t('gst.adj.kind') }, ...HEADS.map((h) => ({ label: t(`gst.r1.col.${h}`), numeric: true })),
    { label: t('books.reason') }, ...(mayFile ? [{ label: t('admin.users.col.actions') }] : [])];
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>{t('gst.adj.title')}</h2>
      <p>{t('gst.adj.intro')}</p>
      <Loaded q={q}>{(r) => (r.items.length === 0 ? <p>{t('gst.adj.empty', { month: monthText(month) })}</p> : (
        <ReportTable caption={t('gst.adj.caption', { month: monthText(month) })} cols={cols}
          rows={r.items.map((a, i) => ({ key: a.id, cells: [String(i + 1), t(`gst.adj.kind.${a.kind}`), ...HEADS.map((h) => formatMoney(a[h])),
            a.reason, ...(mayFile ? [(
              <button key="remove" type="button" className="kit-button" aria-label={t('gst.adj.remove.title', { n: String(i + 1) })}
                onClick={() => setRemoving({ row: a, number: i + 1 })}>{t('gst.adj.remove')}</button>
            )] : [])] }))} />
      ))}</Loaded>
      {mayFile ? <AddForm month={month} /> : null}
      {removing === null ? null : <RemoveDialog {...removing} after={heading} onClose={() => setRemoving(null)} />}
    </section>
  );
}
