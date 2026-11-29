// A month's 3B adjustment, as typed and refused (RAD-169 on RAD-155's /gst/adjustments; ADR-010 §6): a reversal
// (4(B)(2)) or a reclaim (4(D)(1)), the credit under each head and why. A head left blank is 0. The server judges it.
import { addGstAdjustment, removeGstAdjustment, type listGstAdjustments } from '@radcore/lib-accounts/contract';
import { z } from 'zod';
import { t } from '../../../../../lib/i18n/index.ts';

export type Adjustment = z.output<typeof listGstAdjustments.output>['items'][number];

const said = (codes: readonly string[]): Partial<Record<string, string>> =>
  Object.fromEntries(codes.map((c) => [c, t(`gst.adj.err.${c as 'already_filed' | 'reclaim_exceeds_reversed'}`)]));
export const ADD_MESSAGES = said(['already_filed', 'reclaim_exceeds_reversed']);
export const REMOVE_MESSAGES = said(['already_filed']);
export const errorsOf = { add: addGstAdjustment.errors, remove: removeGstAdjustment.errors };

const shape = addGstAdjustment.input.shape;
const head = z.string().trim().transform((v) => (v === '' ? '0' : v)).pipe(shape.igst);
// Text, not dec(): a refine runs even when a head failed its own check, and dec('ten') throws.
const isZero = (v: string) => /^0+(\.0+)?$/.test(v);

export const adjustmentSchema = z.object({ kind: shape.kind, igst: head, cgst: head, sgst: head, cess: head, reason: shape.reason })
  .refine((a) => ![a.igst, a.cgst, a.sgst, a.cess].every(isZero), { path: ['igst'], error: t('gst.adj.err.noAmount') });
export type AdjustmentInput = z.input<typeof adjustmentSchema>;
export const newAdjustment = (): AdjustmentInput => ({ kind: 'reversal', igst: '', cgst: '', sgst: '', cess: '', reason: '' });
