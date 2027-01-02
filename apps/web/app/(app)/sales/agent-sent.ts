/** The agent box's "No agent" on a new invoice, where an empty box means the orders' own agent. */
export const NO_AGENT = 'none';

/** What an invoice form sends for its agent box (D-055): null is nobody; left out, the server takes the orders' on a new
 * invoice and keeps the draft's own on an edit. */
export const agentSent = (box: string, isNew: boolean): { agentId?: string | null } =>
  (isNew && box === '' ? {} : { agentId: box === '' || box === NO_AGENT ? null : box });
