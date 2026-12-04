// The opening balances screens' words (RAD-170 on RAD-162's #553; ADR-009 §14).
import { formatMoney } from '@radcore/lib-common';
import { t } from '../../../../../lib/i18n/index.ts';

/** The approval's refusals. opening_changed is left out on purpose: the server's own words name the line that changed. */
const CODES = ['own_request', 'approver_too_new', 'version_changed', 'not_pending', 'cost_hidden', 'wrong_status', 'year_not_open',
  'period_locked', 'month_filed', 'account_inactive', 'series_full', 'units_mismatch', 'serial_twice', 'not_serialised', 'unit_held'] as const;
export const DECIDE_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`books.opening.err.${c}`)]));

export type OpeningStatus = 'draft' | 'posted' | 'rejected';
/** A draft is one waiting for its approval: nothing is posted. */
export const openingStatus = (s: OpeningStatus) => t(`books.opening.status.${s}`);
export const openingKind = (k: 'stock' | 'balances') => t(`books.opening.kind.${k}`);

/** What Opening Balance Equity takes, as a signed amount: a credit above nothing, a debit below it. */
export const equityText = (equity: string | null): string => {
  if (equity === null) return '';
  if (/^-?0(\.0+)?$/.test(equity)) return t('books.opening.equity.none');
  return equity.startsWith('-') ? t('books.opening.equity.debit', { amount: formatMoney(equity.slice(1)) })
    : t('books.opening.equity.credit', { amount: formatMoney(equity) });
};

/** A serialised line's units: each serial, with its chassis number where it has one. */
export const unitsText = (units: readonly { serialNo: string; chassisNo: string | null }[]) =>
  units.map((u) => (u.chassisNo === null ? u.serialNo : t('books.opening.unit.chassis', { serial: u.serialNo, chassis: u.chassisNo }))).join('; ');

/** Approve is offered only for the request on screen, still current, with every figure readable: the header read,
 * the lines read, and the values not masked. */
export const mayApprove = (o: { pending: boolean; changed: boolean; linesRead: boolean; seesCosts: boolean }) =>
  o.pending && !o.changed && o.linesRead && o.seesCosts;
