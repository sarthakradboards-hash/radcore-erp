'use client';
// GSTR-3B's boxes (RAD-169 on RAD-155's getGstr3b; ADR-010 §6, §7), read-only, as the server built them. Each row is
// named by its box. Nothing is added up or worked out here.
import { formatMoney } from '@radcore/lib-common';
import type { getGstr3b } from '@radcore/lib-gst/contract';
import type { z } from 'zod';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { place, ReturnTable, TAX_COLS, taxCells } from '../gstr1/gstr1-tables.tsx';
import { HEADS, paymentRows } from './gstr3b-rows.ts';

type Gstr3b = z.output<typeof getGstr3b.output>;
type Head = (typeof HEADS)[number];

const HEAD_COLS = HEADS.map((h) => ({ label: `gst.r1.col.${h}` as const, numeric: true }));
const money = (m: string) => formatMoney(m);
const byHead = (x: Record<Head, string>) => HEADS.map((h) => money(x[h]));
const named = (key: MessageKey, cells: string[]) => ({ key, cells: [t(key), ...cells] });
const PAYMENT_COLS: MessageKey[] = ['gst.r3b.col.liability', 'gst.r3b.col.fromIgst', 'gst.r3b.col.fromCgst', 'gst.r3b.col.fromSgst',
  'gst.r3b.col.fromCess', 'gst.r3b.col.rc', 'gst.r3b.col.cash'];

export function Gstr3bTables({ r }: { r: Gstr3b }) {
  const box = { label: 'gst.r3b.col.box' as const };
  const head = { label: 'gst.r3b.col.head' as const };
  return (
    <>
      <ReturnTable rowHeader caption="gst.r3b.t31" cols={[box, ...TAX_COLS]}
        rows={(['a', 'b', 'c', 'd', 'e'] as const).map((k) => named(`gst.r3b.t31.${k}`, taxCells(r.t31[k])))} />
      {Object.values(r.t31.a).some((m) => String(m).startsWith('-')) ? <p className="admin-notice">{t('gst.r3b.t31.negative')}</p> : null}
      <ReturnTable rowHeader caption="gst.r3b.t32" cols={[{ label: 'gst.r1.col.pos' }, { label: 'gst.r1.col.taxable', numeric: true },
        { label: 'gst.r1.col.igst', numeric: true }]}
        rows={r.t32.map((x) => ({ key: x.placeOfSupply, cells: [place(x.placeOfSupply), money(x.taxable), money(x.igst)] }))} />
      <ReturnTable rowHeader caption="gst.r3b.t4" cols={[box, ...HEAD_COLS]}
        rows={(['a2', 'a3', 'a5', 'b1', 'b2', 'c', 'd1', 'd2'] as const).map((k) => named(`gst.r3b.t4.${k}`, byHead(r.t4[k])))} />
      <ReturnTable rowHeader caption="gst.r3b.t5" cols={[box, { label: 'gst.r1.col.value', numeric: true }]}
        rows={(['inter', 'intra'] as const).map((k) => named(`gst.r3b.t5.${k}`, [money(r.t5[k])]))} />
      <ReturnTable rowHeader caption="gst.r3b.t61" cols={[head, ...PAYMENT_COLS.map((label) => ({ label, numeric: true }))]}
        rows={paymentRows(r.t61).map((x) => named(`gst.r1.col.${x.head}`, x.amounts.map(money)))} />
      <ReturnTable rowHeader caption="gst.r3b.credit" cols={[head, { label: 'gst.r3b.col.available', numeric: true },
        { label: 'gst.r3b.col.carried', numeric: true }]}
        rows={HEADS.map((h) => named(`gst.r1.col.${h}`, [money(r.t61.creditAvailable[h]), money(r.t61.carried[h])]))} />
    </>
  );
}
