// A purchase price as an input box's text (RAD-232): its digits, or empty while it's masked. A form only opens for someone
// holding cost:read (NeedsCost), so the mask never reaches a box; this is only for the types.
import type { Masked } from '@radcore/lib-common';
import { asPrice } from '../admin/decimal.ts';

export const plainCost = (x: string | Masked): string => (typeof x === 'string' ? x : '');
export const priceText = (x: string | Masked): string => (typeof x === 'string' ? asPrice(x) : '');
