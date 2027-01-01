// Putting right a serial after a sale (D-068, RAD-278), re-exported by ../contract.ts: asked for with a reason, and done
// only when approved (stock:approve).
import { idString, reason, sessionContract } from '@radcore/lib-common';
import { approvalContracts } from '@radcore/lib-platform/contract';
import { z } from 'zod';

const serial = z.string().trim().min(1, 'Enter the serial number').max(60);

/** Asks to swap a posted, invoiced delivery line's serial for the one the customer really has. */
export const requestUnitSwap = sessionContract('POST', '/sales/deliveries/:id/swaps', 'deliveries:write', {
  input: z.object({ id: idString(), deliveryLineId: idString(), serialOut: serial, serialIn: serial, reason: reason() }),
  output: z.object({ id: idString(), versionHash: z.string() }),
  errors: ['wrong_status', 'swap_not_invoiced', 'not_on_source', 'swap_unit_unavailable', 'chassis_required', 'swap_pending'],
});
export const unitSwapApproval = approvalContracts('unit-swap', 'stock:approve', [
  'wrong_status', 'swap_not_invoiced', 'not_on_source', 'swap_unit_unavailable', 'chassis_required', 'year_not_open',
  'period_locked', 'month_filed', 'account_inactive', 'not_enough_stock', 'batch_short', 'qty_not_positive',
  'batches_mismatch', 'units_mismatch', 'serial_twice', 'not_serialised', 'unit_damaged', 'mixed_condition', 'unit_held',
  'unit_batch', 'series_full', 'no_estimate']);
