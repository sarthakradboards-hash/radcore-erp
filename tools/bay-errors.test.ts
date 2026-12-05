// RAD-187 (ADR-011 §6): `placeOf` refuses a service bay with `use_job` for every document that names a place, so every contract
// that reaches it must declare the code (an undeclared one answers 500).
import { createGoodsReceipt, postGoodsReceipt, updateGoodsReceipt } from '@radcore/lib-purchasing/contract';
import { createSupplierReturn, postSupplierReturn, updateSupplierReturn } from '@radcore/lib-purchasing/contract';
import { stockAdjustmentApproval, stockCountApproval } from '@radcore/lib-stock/contract';
import { describe, expect, it } from 'vitest';

describe('the service bay’s refusal', () => {
  it.each([
    ['goods receipts', [createGoodsReceipt, updateGoodsReceipt, postGoodsReceipt]],
    ['supplier returns', [createSupplierReturn, updateSupplierReturn, postSupplierReturn]],
    ['count and adjustment approvals', [stockCountApproval.decide, stockAdjustmentApproval.decide]],
  ])('is declared on %s', (_name, contracts) => {
    for (const c of contracts) expect(c.errors as readonly string[]).toContain('use_job');
  });
});
