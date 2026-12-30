'use client';
// A compared day's reasons and its reconciled mark (RAD-170 on RAD-167's #775), under migration:write with cost:read.
import { getDayContract, giveReasonsContract, listDaysContract, listFiguresContract, reconcileDayMarkContract } from '@radcore/lib-accounts/contract';
import { useId, useRef, useState } from 'react';
import { TextAreaField } from '../../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../../components/ui/form/form.tsx';
import { useApiMutation } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../../admin/shared.tsx';
import { MARK_MESSAGES, REASON_MESSAGES, reasonSchema, ROWS_MAX } from '../compare-values.ts';

const day = [getDayContract, listDaysContract];

type Row = { id: string; needsReason: boolean; reason: string | null };

/** One reason for the ticked rows in view; `stock`: the stock value row while it needs one, which no table row holds. */
export function ReasonForm({ date, rows, stock, onSaved }: { date: string; rows: readonly Row[]; stock: Row | null; onSaved: () => void }) {
  const headingId = useId();
  const stockId = useId();
  const [withStock, setWithStock] = useState(false);
  const [saves, setSaves] = useState(0);
  // A save disables its own button and empties the form, so focus goes to the heading, not the body.
  const heading = useRef<HTMLHeadingElement>(null);
  const give = useApiMutation(giveReasonsContract, { invalidates: [...day, listFiguresContract] });
  const needing = rows.filter((r) => r.needsReason);
  const chosen = stock !== null && withStock ? [...needing, stock] : needing;
  const ids = chosen.map((r) => r.id);
  const replaced = chosen.filter((r) => r.reason !== null).length;
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} ref={heading} tabIndex={-1}>{t('books.compare.give')}</h2>
      <p>{t('books.compare.give.intro')}</p>
      {stock === null ? null : (
        <div className="kit-field kit-check">
          <span className="kit-check-row">
            <input id={stockId} type="checkbox" checked={withStock} onChange={(e) => setWithStock(e.currentTarget.checked)} />
            <label htmlFor={stockId}>{t('books.compare.give.stock')}</label>
          </span>
        </div>
      )}
      {/* Keyed so a saved reason leaves an empty box. */}
      <Form key={saves} aria-labelledby={headingId} schema={reasonSchema} messages={REASON_MESSAGES} saved={t('books.compare.give.saved')}
        defaultValues={{ reason: '' }}
        onSubmit={async ({ reason }) => {
          await give.submit({ date, rowIds: ids, reason });
          setSaves((n) => n + 1);
          setWithStock(false);
          onSaved();
          heading.current?.focus();
        }}>
        <TextAreaField name="reason" label={t('books.compare.give.reason')} />
        {needing.length === rows.length ? null : <p>{t('books.compare.give.some', { n: String(needing.length), all: String(rows.length) })}</p>}
        {replaced === 0 ? null : <p>{t('books.compare.give.replaces', { n: String(replaced) })}</p>}
        {ids.length > ROWS_MAX ? <p role="alert" className="kit-form-alert">{t('books.compare.give.tooMany', { n: String(ROWS_MAX) })}</p> : null}
        <SubmitButton missing={ids.length === 0 ? t('books.compare.give.none') : ids.length > ROWS_MAX ? t('books.compare.give.tooMany', { n: String(ROWS_MAX) }) : undefined}>{t('books.compare.give.save', { n: String(ids.length) })}</SubmitButton>
      </Form>
    </section>
  );
}

/** `onMarked`: the button goes with the mark, so the page says where focus goes. */
export function MarkDay({ date, onMarked }: { date: string; onMarked: () => void }) {
  const [asking, setAsking] = useState(false);
  const mark = useApiMutation(reconcileDayMarkContract, { invalidates: day });
  return (
    <div className="kit-actions">
      <button type="button" className="kit-button kit-button-primary" onClick={() => setAsking(true)}>{t('books.compare.mark')}</button>
      <ConfirmDialog open={asking} onOpenChange={setAsking} messages={MARK_MESSAGES} title={t('books.compare.mark')}
        body={t('books.compare.mark.body')} action={t('books.compare.mark')} done={t('books.compare.mark.done')}
        onConfirm={async () => {
          await mark.submit({ date });
          setTimeout(onMarked, 0);
        }} />
    </div>
  );
}
