'use client';
// An action the server's checks can stop (posting an invoice or a delivery, confirming an order): the dialog asks, runs it,
// and when the checks find issues (needs_override) shows what the server named and offers to ask for an override, which
// someone holding sales:override decides. The screen holds no check of its own; it words what the server says.
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { z } from 'zod';
import { CloseButton, Dialog } from '../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../components/ui/dialog/form-dialog.tsx';
import { Form } from '../../../components/ui/form/form.tsx';
import { later } from '../../../components/ui/live-region.tsx';
import { ApiError } from '../../../lib/api-client.ts';
import { t } from '../../../lib/i18n/index.ts';
import { SALES_MESSAGES } from './shared.tsx';

const nothing = z.object({});
/** The pressed button has gone: the keyboard goes to the one that took its place. */
const take = (el: HTMLButtonElement | null) => el?.focus();

export function OverrideConfirm({ open, onOpenChange, title, body, action, overrideBody, overrideAction, onConfirm, onAskOverride,
  messages = SALES_MESSAGES, customerHref, note, waiting = false }: {
  /** An override is already asked for and undecided: it isn't offered again. */
  waiting?: boolean;
  open: boolean; onOpenChange: (open: boolean) => void; title: string; body: string; action: string;
  overrideBody: string; overrideAction: string;
  /** Runs the action; what it returns is said to screen readers. */
  onConfirm: () => Promise<string>;
  onAskOverride: () => Promise<string>;
  /** The screen's words for the refusals; the sales ones unless the document words a code differently. */
  messages?: Partial<Record<string, string>>;
  /** Where the customer is edited, offered when the refusal is their missing address (Rule 46), which the server names; null for
   * someone who can't edit customers, who is told to ask instead. */
  customerHref?: string | null;
  /** Said above the buttons: what the person should see before pressing. */
  note?: ReactNode;
}) {
  const [needsOverride, setNeedsOverride] = useState(false);
  const [noAddress, setNoAddress] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const shut = (isOpen: boolean) => {
    if (!isOpen) { setNeedsOverride(false); setNoAddress(false); setProblem(null); }
    onOpenChange(isOpen);
  };
  const ask = async () => {
    try {
      const said = await onAskOverride();
      shut(false);
      later(said);
    } catch (e) {
      setProblem(e instanceof ApiError ? messages[e.code] ?? e.message : t('error.title'));
    }
  };
  return (
    <Dialog open={open} onOpenChange={shut} title={title} description={body}>
      {note}
      <Form schema={nothing} saved={false} messages={messages} defaultValues={{}}
        onSubmit={async () => {
          try {
            const said = await onConfirm();
            shut(false);
            later(said);
          } catch (e) {
            // The form shows what the server found; asking for an override is the way on from it.
            if (e instanceof ApiError && e.code === 'needs_override') setNeedsOverride(true);
            setNoAddress(e instanceof ApiError && e.code === 'buyer_details_required');
            throw e;
          }
        }}>
        {needsOverride ? null : <FormActions cancel={t('sales.cancel')} submit={action} />}
      </Form>
      {!noAddress || customerHref === undefined ? null : customerHref === null ? <p>{t('sales.invoice.err.customerAsk')}</p>
        : <p><Link href={customerHref}>{t('sales.invoice.err.customerLink')}</Link></p>}
      {needsOverride && waiting ? (
        <>
          <p>{t('sales.order.override.pending')}</p>
          <div className="kit-actions"><CloseButton>{t('sales.cancel')}</CloseButton></div>
        </>
      ) : needsOverride ? (
        <div>
          <p>{overrideBody}</p>
          {problem === null ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
          <div className="kit-actions">
            <CloseButton>{t('sales.cancel')}</CloseButton>
            <button ref={take} type="button" className="kit-button kit-button-primary" onClick={() => void ask()}>{overrideAction}</button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
