/** The last `n` regular months that have a total, oldest first. `GET /payroll/months` lists oldest first, so the last are the latest;
 * a month whose total the viewer's key hides has none. */
export function latestPaid<T extends { kind: string; total: string | null | object }>(items: readonly T[], n = 6): T[] {
  return items.filter((m) => m.kind === 'regular' && typeof m.total === 'string').slice(-n);
}
