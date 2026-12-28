// An interface extending Array is not an array type: D7 still walks what it adds (RAD-177).
import type { SalesTx } from '../../../db/src/sales/index.ts';
interface Rows extends Array<string> { tx: SalesTx }
export const rows: Rows = null as never;
