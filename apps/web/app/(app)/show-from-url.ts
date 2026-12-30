import { useSearchParams } from 'next/navigation';
import { dateString } from '@radcore/lib-common';
import { useState } from 'react';
import type { ListFilterValue } from '../../components/ui/table/list-filter.tsx';

/** A list's first status choice (or another filter's, as `param`): the one `?status=` names (Home's waiting counts open lists this way), else 'all'. */
export function useShowFromUrl<T extends string>(statuses: readonly T[], param = 'status'): T | 'all' {
  const asked = useSearchParams().get(param);
  return statuses.find((s) => s === asked) ?? 'all';
}

/** Writes choices to the address, which the page reads them back from (as the order list does), so the menu link clears
 * them and Back, a reload and a copied link keep them. Typed search text never goes in (ADR-001). */
export function chooseInUrl(chosen: Record<string, string | undefined>): void {
  const q = new URLSearchParams(window.location.search);
  for (const [k, v] of Object.entries(chosen)) {
    if (v === undefined || v === '' || v === 'all') q.delete(k);
    else q.set(k, v);
  }
  window.history.replaceState(null, '', q.size === 0 ? window.location.pathname : `?${q.toString()}`);
}

/** A list's filter for its search box and date range: the dates in the address, the search text in the page. */
export function useListFilter() {
  const params = useSearchParams();
  const [search, setSearch] = useState<string>();
  const found = Object.fromEntries(['from', 'to'].flatMap((k) => {
    const v = params.get(k);
    return v !== null && dateString().safeParse(v).success ? [[k, v]] : [];
  }));
  // A range typed backwards in the address is no range: the server would refuse it, and the boxes can't send one.
  const backwards = found['from'] !== undefined && found['to'] !== undefined && found['from'] > found['to'];
  const dates: ListFilterValue['dates'] = backwards || Object.keys(found).length === 0 ? undefined : found;
  const filter: ListFilterValue = { ...(search === undefined ? {} : { search }), ...(dates === undefined ? {} : { dates }) };
  const onFilter = (value: ListFilterValue) => { setSearch(value.search); chooseInUrl({ from: value.dates?.from, to: value.dates?.to }); };
  return { filter, dates, onFilter };
}
