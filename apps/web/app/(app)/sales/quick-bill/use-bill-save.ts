'use client';
// Saving or holding a bill, for Quick bill and New invoice (RAD-249): the preview is read once more before a save, and a total that
// moved since the person looked waits for them to look again; a refusal a hold answers is remembered for the choice.
import { createQuickBill, holdQuickBill, listHeldQuickBills, listInvoices, previewQuickBill } from '@radcore/lib-sales/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { dec } from '@radcore/lib-common';
import { ApiError, callContract } from '../../../../lib/api-client.ts';
import { keyOf, useApiMutation } from '../../../../lib/api/query.ts';
import type { Sold } from './quick-bill-done.tsx';
import type { QuickBillValues, Refusal } from './quick-bill-values.ts';

type Figures = { total: string; left: string; issues: readonly string[] };

export function useBillSave() {
  const client = useQueryClient();
  const save = useApiMutation(createQuickBill, { invalidates: [listInvoices] });
  const hold = useApiMutation(holdQuickBill, { invalidates: [listHeldQuickBills] });
  const [refused, setRefused] = useState<Refusal>(null);
  const [figures, setFigures] = useState<Figures | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const onFigures = useCallback((f: Figures | null) => setFigures(f), []);
  const reset = () => { setRefused(null); setFigures(null); setMoved(null); };
  /** The bill saved, 'held', or null when the total moved and nothing was sent. */
  const submit = async (v: QuickBillValues): Promise<Sold | 'held' | null> => {
    setMoved(null);
    if (v.mode === 'hold') {
      await hold.submit({ ...v.bill, ...(v.buyer === undefined ? {} : { buyer: v.buyer }) });
      return 'held';
    }
    // Once more before the save: if the total is not what the person was looking at, they look again first.
    const fresh = await callContract(previewQuickBill, v.bill, { idempotencyKey: crypto.randomUUID() });
    if (figures !== null && !dec(fresh.total).eq(figures.total)) {
      setFigures({ total: fresh.total, left: fresh.left, issues: fresh.issues });
      setMoved(fresh.total);
      // The figures on screen are the old ones until the preview is read again.
      await client.invalidateQueries({ queryKey: keyOf(previewQuickBill) });
      return null;
    }
    try {
      return await save.submit(v.bill);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'needs_override') setRefused('override');
      if (e instanceof ApiError && e.code === 'walk_in_pays_in_full') setRefused('walk_in');
      throw e;
    }
  };
  return { submit, refused, figures, onFigures, moved, reset };
}
