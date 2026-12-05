import { useSearchParams } from 'next/navigation';

/** A list's first status choice: the one `?status=` names (Home's waiting counts open lists this way), else 'all'. */
export function useShowFromUrl<T extends string>(statuses: readonly T[]): T | 'all' {
  const asked = useSearchParams().get('status');
  return statuses.find((s) => s === asked) ?? 'all';
}
