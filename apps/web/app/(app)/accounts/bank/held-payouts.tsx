'use client';
// Held payouts (RAD-201, ADR-013 §8): a card machine's or the store's payout the books could not take as it stood (not in rupees,
// nothing arrived, a closed period) is kept here with its reasons, never dropped. Under bank:reconcile, since a payout is accounts'
// work: the person books it by hand, then closes it here with the reason; closing books nothing.
import { formatDate, formatMoment, formatMoney } from '@radcore/lib-common';
import { closeHeldPayout, listHeldPayouts } from '@radcore/lib-sales/contract';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { ReasonDialog } from '../../../../components/ui/dialog/reason-dialog.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import '../../../../components/ui/table/table.css';

type Row = z.output<typeof listHeldPayouts.output>['items'][number];
// The list is the newest 200 (the server's cap): when it is full, say it is cut off.
const CAP = 200;
const MESSAGES = { wrong_status: t('books.bank.held.err.wrong_status'), not_found: t('books.bank.held.err.not_found') };

export function HeldPayouts() {
  const q = useApiQuery(listHeldPayouts, {});
  const close = useApiMutation(closeHeldPayout, { invalidates: [listHeldPayouts] });
  const [closing, setClosing] = useState<Row | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const statusLine = useRef<HTMLDivElement>(null);
  const sent = useRef(false); // whether the open box's close was sent: done or refused
  const cols: Column<Row>[] = [
    { id: 'when', header: t('books.bank.held.col.when'), cell: (r) => formatMoment(r.createdAt) },
    { id: 'ref', header: t('books.bank.held.col.ref'), cell: (r) => `${t(`books.bank.held.channel.${r.channel}`)} ${r.reference}` },
    { id: 'paidOn', header: t('books.bank.held.col.paidOn'), cell: (r) => formatDate(r.paidOn) },
    { id: 'net', header: t('books.bank.held.col.net'), numeric: true, total: (r) => r.net, cell: (r) => formatMoney(r.net) },
    { id: 'fee', header: t('books.bank.held.col.fee'), numeric: true, total: (r) => r.fee, cell: (r) => formatMoney(r.fee) },
    { id: 'why', header: t('books.bank.held.col.why'), cell: (r) => r.reasons.map((x) => x.message).join('; ') },
    { id: 'actions', header: t('books.bank.held.col.actions'), cell: (r) => (
      <button type="button" className="kit-button" aria-label={t('books.bank.held.closeFor', { name: r.reference })} onClick={() => { sent.current = false; setClosing(r); }}>{t('books.bank.held.close')}</button>
    ) },
  ];
  return (
    <section aria-labelledby="held-payouts-h">
      <h2 id="held-payouts-h">{t('books.bank.held')}</h2>
      <p>{t('books.bank.held.intro')}</p>
      <div role="status" ref={statusLine} tabIndex={-1}>{said}</div>
      {(q.data?.items.length ?? 0) >= CAP ? <p className="kit-hint">{t('books.bank.held.cut', { n: String(CAP) })}</p> : null}
      <DataTable caption={t('books.bank.held')} columns={cols} rowKey={(r) => r.id} empty={t('books.bank.held.empty')} list={{
        items: q.data?.items ?? [], hasNextPage: false, fetchNextPage: () => undefined, isFetchingNextPage: false,
        isPending: q.isPending, error: q.error, refetch: () => void q.refetch(),
      }} />
      {closing === null ? null : (
        <ReasonDialog open onOpenChange={(open) => { if (!open) {
          setClosing(null);
          void q.refetch();
          // Closed without sending, the box gives focus back to the row's button. Otherwise the row may be gone: after the
          // box has given focus back (or its trap keeps it), go to the status line.
          if (sent.current) setTimeout(() => statusLine.current?.focus(), 0);
        } }} title={t('books.bank.held.closeFor', { name: closing.reference })}
          description={t('books.bank.held.closeBody')} action={t('books.bank.held.close')} done={t('books.bank.held.closed')} messages={MESSAGES}
          onConfirm={async (reason) => {
            sent.current = true;
            await close.submit({ id: closing.id, reason });
            setSaid(t('books.bank.held.closed'));
            // After the dialog gives its focus back, or its trap keeps it.
            setTimeout(() => statusLine.current?.focus(), 0);
          }} />
      )}
    </section>
  );
}
