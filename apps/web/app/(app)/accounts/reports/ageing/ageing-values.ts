// The ageing's date and columns (RAD-169 on RAD-160's ageing; ADR-009 §13).
import { dateString, indiaDate } from '@radcore/lib-common';
import { z } from 'zod';
import { t } from '../../../../../lib/i18n/index.ts';

export const BUCKETS = ['balance', 'notDue', 'days1to30', 'days31to60', 'days61to90', 'over90', 'notOnABill'] as const;

// Never before today (the server's ageing_in_past): each bill's open amount is today's, and the date only counts days.
export const askedOn = z.object({ on: dateString() })
  .refine((v) => v.on >= indiaDate(new Date()), { error: t('reports.ageing.err.past'), path: ['on'] });
