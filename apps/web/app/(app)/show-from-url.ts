import { useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

/** A list's first status choice (or another filter's, as `param`): the one `?status=` names (Home's waiting counts open lists this way), else 'all'. */
export function useShowFromUrl<T extends string>(statuses: readonly T[], param = 'status'): T | 'all' {
  const asked = useSearchParams().get(param);
  return statuses.find((s) => s === asked) ?? 'all';
}

/** A list's first date range, from `?from=` and `?to=` (a dashboard figure's link, RAD-262). */
export function useDatesFromUrl(): { from?: string; to?: string } | undefined {
  const params = useSearchParams();
  const dates = Object.fromEntries(['from', 'to'].flatMap((k) => {
    const v = params.get(k);
    return v !== null && /^\d{4}-\d{2}-\d{2}$/.test(v) ? [[k, v]] : [];
  }));
  return Object.keys(dates).length === 0 ? undefined : dates;
}

/** Keeps what's chosen in the address, so Back, a reload and a copied link keep it. Typed search text never goes in (ADR-001). */
export function useKeepInUrl(chosen: Record<string, string | undefined>) {
  const query = new URLSearchParams(Object.entries(chosen).filter((e): e is [string, string] => e[1] !== undefined && e[1] !== 'all' && e[1] !== '')).toString();
  useEffect(() => { window.history.replaceState(null, '', query === '' ? window.location.pathname : `?${query}`); }, [query]);
}
