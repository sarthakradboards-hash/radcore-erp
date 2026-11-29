// Moving from Vyapar (M5-16, RAD-162; ADR-009 §14): the day RadCore takes over the books, and the opening balances'
// number series. Every opening entry is dated the day before the cut-over, so nothing in the old books' last day
// overlaps the new books' first.
import { dateString } from '@radcore/lib-common';
import { defineSeries, defineSetting } from '@radcore/lib-platform';

/** The day RadCore's books start (set at go-live, M8); unset, no opening step runs (cut_over_not_set). */
export const CUT_OVER_DATE = defineSetting('accounts.cut_over_date', dateString().nullable(), null, {
  label: 'Cut-over date',
  description: 'The day RadCore’s books start, as YYYY-MM-DD. Opening balances are dated the day before. Leave it blank until go-live.',
  input: { kind: 'text' },
});

/** The opening balances' numbers (OB), drawn when one is approved and posted. */
export const OPENING_SERIES = defineSeries('accounts.opening', 'OB', { label: 'Opening balances' });
