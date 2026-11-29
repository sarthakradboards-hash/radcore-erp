// The ageing's buckets (RAD-160): a due date's days past `on`, edges included.
import { describe, expect, it } from 'vitest';
import { bucketOf } from './ageing.ts';

describe('the ageing buckets', () => {
  it('puts a due date in not due, 1 to 30, 31 to 60, 61 to 90 or over 90 days past due', () => {
    const on = '2026-11-30';
    expect(['2026-12-01', '2026-11-30', '2026-11-29', '2026-10-31', '2026-10-30', '2026-10-01', '2026-09-30', '2026-09-01', '2026-08-31']
      .map((due) => bucketOf(due, on))).toEqual(['notDue', 'notDue', 'days1to30', 'days1to30', 'days31to60', 'days31to60', 'days61to90',
      'days61to90', 'over90']);
  });
});
