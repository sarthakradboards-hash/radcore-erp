// The open documents brought over from Vyapar (RAD-170 on RAD-166's #765): their words and amounts.
import type { listOpeningDocuments } from '@radcore/lib-accounts/contract';
import { formatMoney } from '@radcore/lib-common';
import type { z } from 'zod';
import { t } from '../../../../../lib/i18n/index.ts';

export type OpeningDocument = z.output<typeof listOpeningDocuments.output>['items'][number];
export const TYPES = ['invoice', 'bill', 'receipt', 'payment'] as const satisfies readonly OpeningDocument['type'][];

export const typeText = (type: OpeningDocument['type']) => t(`books.documents.type.${type}`);
/** A bill's amounts are costs: null without cost:read. */
export const amountText = (v: string | null) => (v === null ? t('kit.masked') : formatMoney(v));
