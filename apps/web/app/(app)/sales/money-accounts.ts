// The accounts money is taken into or paid from (RAD-127): the switched-on money accounts from GET /money-accounts
// (money_accounts:read), which needs no look at the chart. A person without the key, or a failed read, gets 'hidden'.
import { listMoneyAccounts } from '@radcore/lib-accounts/contract';
import { useApiQuery } from '../../../lib/api/query.ts';
import { readFailure } from '../../../lib/api/read-failure.ts';

export function useMoneyAccounts(): { value: string; label: string; cash: boolean }[] | 'hidden' | null {
  const q = useApiQuery(listMoneyAccounts, {});
  // A failed re-read keeps the accounts already read, and the form that offers them.
  if (q.data === undefined) return q.error === null ? null : 'hidden';
  return q.data.items.map((a) => ({ value: a.id, label: a.name, cash: a.cash }));
}

/** A first read that failed for a reason other than the person's rights: a screen says so, rather than that they can't see. */
export function useMoneyAccountsFault(): { error: unknown; retry: () => unknown } | null {
  const q = useApiQuery(listMoneyAccounts, {});
  return q.data === undefined && q.error !== null && !readFailure(q.error).refused ? { error: q.error, retry: q.refetch } : null;
}
