'use client';
// The settlement imports made so far, newest first (RAD-201, ADR-013 §8): which kind, which file, when, by whom and how it went,
// with Undo on one that was imported: every payout it booked is reversed and the held ones closed, so the file can be imported
// again as the right kind. The list is bank:read's; Undo is bank:reconcile's.
import { formatMoment } from '@radcore/lib-common';
import { listHeldPayouts, listSettlementImports, undoSettlementImport } from '@radcore/lib-sales/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { ReasonDialog } from '../../../../components/ui/dialog/reason-dialog.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { keyOf, useApiList, useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import '../../../../components/ui/table/table.css';

type Row = z.output<typeof listSettlementImports.output>['items'][number];
const MESSAGES = {
  wrong_status: t('books.settle.undo.err.wrong_status'), bank_matched: t('books.settle.undo.err.bank_matched'), undo_unavailable: t('books.settle.undo.err.undo_unavailable'),
  period_locked: t('books.settle.undo.err.period_locked'), year_not_open: t('books.settle.undo.err.year_not_open'), month_filed: t('books.settle.undo.err.month_filed'),
};

export function SettlementList({ mayUndo }: { mayUndo: boolean }) {
  const client = useQueryClient();
  const list = useApiList(listSettlementImports, { filter: {} });
  const undo = useApiMutation(undoSettlementImport, { invalidates: [listSettlementImports, listHeldPayouts] });
  const [undoing, setUndoing] = useState<Row | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const statusLine = useRef<HTMLDivElement>(null);
  const sent = useRef(false); // whether the open box's undo was sent: done or refused
  const name = (r: Row) => r.filename ?? formatMoment(r.createdAt);
  const cols: Column<Row>[] = [
    { id: 'when', header: t('books.settle.list.col.when'), cell: (r) => formatMoment(r.createdAt) },
    { id: 'kind', header: t('books.settle.list.col.kind'), cell: (r) => t(`books.settle.source.${r.source}`) },
    { id: 'file', header: t('books.settle.list.col.file'), cell: (r) => r.filename ?? '' },
    { id: 'by', header: t('books.settle.list.col.by'), cell: (r) => r.createdBy.displayName ?? '' },
    { id: 'status', header: t('books.settle.list.col.status'), cell: (r) => t(`books.settle.list.status.${r.status}`) },
    { id: 'counts', header: t('books.settle.list.col.counts'), cell: (r) => (r.status === 'queued' || r.status === 'refused' ? '' : t('books.settle.counts', { booked: String(r.booked ?? 0), held: String(r.held ?? 0), present: String(r.present ?? 0) })) },
    ...(mayUndo ? [{ id: 'actions', header: t('books.settle.list.col.actions'), cell: (r: Row) => (r.status !== 'imported' ? null : (
      <button type="button" className="kit-button" aria-label={t('books.settle.undo.for', { name: name(r) })} onClick={() => { sent.current = false; setUndoing(r); }}>{t('books.settle.undo')}</button>
    )) }] : []),
  ];
  return (
    <section aria-labelledby="settle-list-h">
      <h2 id="settle-list-h">{t('books.settle.list')}</h2>
      <div role="status" ref={statusLine} tabIndex={-1}>{said}</div>
      <DataTable caption={t('books.settle.list')} columns={cols} rowKey={(r) => r.id} list={list} empty={t('books.settle.list.empty')} />
      {undoing === null ? null : (
        <ReasonDialog open onOpenChange={(open) => { if (!open) {
          setUndoing(null);
          // Refused or done, the list as it now is (a refusal may mean it changed under the person).
          void client.invalidateQueries({ queryKey: keyOf(listSettlementImports) });
          // Closed without sending, the box gives focus back to the Undo button. Otherwise the button may be gone: after the
          // box has given focus back (or its trap keeps it), go to the status line.
          if (sent.current) setTimeout(() => statusLine.current?.focus(), 0);
        } }} title={t('books.settle.undo.for', { name: name(undoing) })}
          description={t('books.settle.undo.body', { name: name(undoing), kind: t(`books.settle.source.${undoing.source}`), n: String(undoing.booked ?? 0), held: String(undoing.held ?? 0) })}
          action={t('books.settle.undo')} done={t('books.settle.undone')} messages={MESSAGES}
          onConfirm={async (reason) => {
            sent.current = true;
            const { leftBookedByHand: n } = await undo.submit({ id: undoing.id, reason });
            setSaid(n === 0 ? t('books.settle.undone') : `${t('books.settle.undone')} ${t('books.settle.undone.byHand', { n: String(n) })}`);
          }} />
      )}
    </section>
  );
}
