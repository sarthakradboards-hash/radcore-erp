'use client';
// How many quotes or orders are in each status (RAD-125): they show on the list's tabs ("Sent 4", RAD-207). The server counts
// them with a contract of its own (a list never adds up a whole ledger, ADR-001, RC-176); a person who can't read them, or a
// count that fails, simply sees tabs without numbers.
import { countOrders, countQuotes } from '@radcore/lib-sales/contract';
import { useApiQuery } from '../../../lib/api/query.ts';

export function useStatusCounts(kind: 'quote' | 'order'): Record<string, number | undefined> | undefined {
  return useApiQuery(kind === 'quote' ? countQuotes : countOrders, {}).data?.byStatus;
}
