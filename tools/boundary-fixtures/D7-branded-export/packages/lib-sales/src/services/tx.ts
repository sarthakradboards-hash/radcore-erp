// A branded string is an intersection, not a primitive: D7 still walks its members (RAD-177).
import type { SalesTx } from '../../../db/src/sales/index.ts';
export const key: string & { tx: SalesTx } = null as never;
