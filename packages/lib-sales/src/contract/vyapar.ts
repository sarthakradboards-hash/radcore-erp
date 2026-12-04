// Moving from Vyapar (M5-16, RAD-162; ADR-009 §14), re-exported by ../contract.ts: step 2, the items, under
// migration:write. It's lib-sales' because only lib-sales reaches all it writes: the items (lib-stock), their GST
// rate's check (lib-gst) and their sale prices, a draft of the default price list (ADR-002 §4). Like every contract
// file it imports only zod, lib-common and other libraries' contract entries (D5).
import { importContract } from '@radcore/lib-platform/contract';

/** Step 2, items: POST /imports/sales/vyapar-items and GET /imports/sales/vyapar-items/:id, after the parties. */
export const vyaparItemsContract = importContract('sales.vyapar-items', 'migration:write', ['opening_closed']);
