import { useSearchParams } from 'next/navigation';

/** A list's first status choice (or another filter's, as `param`): the one `?status=` names (Home's waiting counts open lists this way), else 'all'. */
export function useShowFromUrl<T extends string>(statuses: readonly T[], param = 'status'): T | 'all' {
  const asked = useSearchParams().get(param);
  return statuses.find((s) => s === asked) ?? 'all';
}
