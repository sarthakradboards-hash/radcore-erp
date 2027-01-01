'use client';
// Saving or holding a bill, for Quick bill and New invoice (RAD-249): the preview is read once more before a save, and a total that
// moved since the person looked waits for them to look again; a refusal a hold answers is remembered for the choice.
import { createQuickBill, holdQuickBill, listHeldQuickBills, listInvoices, previewQuickBill } from '@radcore/lib-sales/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { dec, formatMoney } from '@radcore/lib-common';
import { ApiError, callContract } from '../../../../lib/api-client.ts';
import { keyOf, useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import type { Sold } from './quick-bill-done.tsx';
import type { Figures } from './quick-bill-extras.tsx';
import type { QuickBillValues, Refusal } from './quick-bill-values.ts';

export function useBillSave() {
  const client = useQueryClient();
  const save = useApiMutation(createQuickBill, { invalidates: [listInvoices] });
  const hold = useApiMutation(holdQuickBill, { invalidates: [listHeldQuickBills] });
  const [refused, setRefused] = useState<Refusal>(null);
  const [figures, setFigures] = useState<Figures | null>(null);
  const onFigures = useCallback((f: Figures | null) => setFigures(f), []);
  const reset = () => { setRefused(null); setFigures(null); };
  /** The bill saved or 'held'. When the total moved nothing is sent, and the form says so as it says any refusal. */
  const submit = async (v: QuickBillValues): Promise<Sold | 'held'> => {
    if (v.mode === 'hold') {
      await hold.submit({ ...v.bill, ...(v.buyer === undefined ? {} : { buyer: v.buyer }) });
      return 'held';
    }
    // Once more before the save: if the total is not what the person was looking at, they look again first.
    const fresh = await callContract(previewQuickBill, v.bill, { idempotencyKey: crypto.randomUUID() });
    if (figures !== null && !dec(fresh.total).eq(figures.total)) {
      setFigures({ of: figures.of, total: fresh.total, paid: fresh.paid, left: fresh.left, issues: fresh.issues, lines: fresh.lines });
      // The figures on screen are the old ones until the preview is read again.
      await client.invalidateQueries({ queryKey: keyOf(previewQuickBill) });
      const message = t('sales.quick.preview.moved', { total: formatMoney(fresh.total) });
      throw new ApiError(409, { code: 'total_moved', message, requestId: '', issues: [] });
    }
    try {
      return await save.submit(v.bill);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'needs_override') setRefused('override');
      if (e instanceof ApiError && e.code === 'walk_in_pays_in_full') setRefused('walk_in');
      throw e;
    }
  };
  return { submit, refused, figures, onFigures, reset };
}
