// Transaction advisory locks (ADR-006 §1 step 6, RAD-115), for a lock with no row to take; the SQL is fixed here and the
// key bound, so a library needs no raw SQL (L1). A hash collision only makes two keys take turns together.
import { sql } from 'drizzle-orm';
import { rawOf, type Tx } from './tx.ts';

/** Takes each key's turn in the order given, waiting while another transaction holds it. One already held is free. */
export async function takeTurns(tx: Tx, keys: readonly string[]): Promise<void> {
  for (const key of keys) await rawOf(tx).execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/** A series' next count in one statement (RC-200): the insert selects from the turn's CTE, so the lock is held before
 * the counter row is touched. The counter's trigger moves `last` and sets a year's prefix (0038, RAD-132). */
export async function drawCounter(tx: Tx, o: { turn: string; series: string; financialYear: string; prefix: string }):
  Promise<{ last: number; prefix: string } | undefined> {
  const result = await rawOf(tx).execute(sql`with turn as (select pg_advisory_xact_lock(hashtextextended(${o.turn}, 0)))
    insert into radcore.number_counters (series, financial_year, prefix) select ${o.series}, ${o.financialYear}, ${o.prefix} from turn
    on conflict (series, financial_year) do update set last = radcore.number_counters.last returning last, prefix`);
  return (result as unknown as { rows: { last: number; prefix: string }[] }).rows[0];
}

/** Moves a series that never resets past its next number (ADR-011 §3) through its SECURITY DEFINER function (0138),
 * which takes the series' turn and writes the audited jump: the counter's trigger lets nothing else skip a number. */
export async function setSeriesNext(tx: Tx, o: { series: string; prefix: string; next: number; reason: string }): Promise<void> {
  await rawOf(tx).execute(sql`select radcore.set_series_next(${o.series}, ${o.prefix}, ${o.next}::integer, ${o.reason})`);
}

/** Moves the period lock (M5-09, RAD-157) through its SECURITY DEFINER function (0095): the app login can't write it. */
export async function setPeriodLock(tx: Tx, through: string): Promise<void> {
  await rawOf(tx).execute(sql`select radcore.set_period_lock(${through}::date)`);
}

/** Moves a return's filed-month lock (M5-08, RAD-156) through its SECURITY DEFINER function, as above. */
export async function setFiledLock(tx: Tx, ret: 'gstr1' | 'gstr3b', through: string | null): Promise<void> {
  await rawOf(tx).execute(sql`select radcore.set_filed_lock(${ret}, ${through}::date)`);
}
