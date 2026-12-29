// Step 5 of moving from Vyapar (M5-17, RAD-166; ADR-009 §14), re-exported by ./contract-vyapar: the open documents'
// import, after the account balances, and the screens' reads of what it brought in.
import { dateString, idString, listInput, listOf, moneyString, percentString, sessionContract } from '@radcore/lib-common';
import { importContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';

/** POST /imports/accounts/vyapar-open-documents and GET …/:id. Committed once, and posted at once (no approval). */
export const vyaparOpenDocumentsContract = importContract('accounts.vyapar-open-documents', 'migration:write',
  ['opening_closed', 'cut_over_not_set', 'period_locked', 'year_not_open']);

const type = z.enum(['invoice', 'bill', 'receipt', 'payment']);
const document = z.object({
  id: idString(), type, partyId: idString(), partyName: z.string(), number: z.string(), date: dateString(), dueDate: dateString().nullable(),
  // `settled` is what has been paid on an invoice or bill, or applied and refunded from a receipt or payment.
  // A bill's amounts, and its lines', are costs (RAD-232): null without cost:read. Not cost(), which would hide an
  // invoice's too.
  amount: moneyString().nullable(), settled: moneyString().nullable(), open: moneyString().nullable(),
});

/** GET /opening/documents (reports:read): newest first by Vyapar's date, a page at a time, of one type or party. */
export const listOpeningDocuments = sessionContract('GET', '/opening/documents', 'reports:read', {
  input: listInput(z.object({ type: type.optional(), partyId: idString().optional() })), output: listOf(document),
});

/** GET /opening/documents/:type/:id (reports:read): one document, with an invoice's or bill's lines by GST rate. */
export const getOpeningDocument = sessionContract('GET', '/opening/documents/:type/:id', 'reports:read', {
  input: z.object({ type, id: idString() }),
  output: document.extend({ placeOfSupply: z.string().nullable(), // `left`: what a credit note may still take of an invoice's line (RAD-166); a bill takes none.
    lines: z.array(z.object({ id: idString(), gstRate: percentString(), taxable: moneyString().nullable(), tax: moneyString().nullable(),
      left: z.object({ taxable: moneyString(), tax: moneyString() }).nullable() })) }),
});
