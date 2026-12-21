// A lead quoted (BRD AC-04, RAD-229): its party found in Masters or made there, a draft quote for them, the lead
// converted. The lead's row lock makes two of these take turns, so one lead makes one party and one quote;
// ux_sales_quotes_lead backs that.
import { salesQuotes, salesTx } from '@radcore/db/sales';
import { addParty, companyForInvoice, partiesWithPhone, partyWithGstin } from '@radcore/lib-accounts';
import type { In, Out } from '@radcore/lib-common';
import { holdLeadToQuote, leadConverted, linkLeadParty } from '@radcore/lib-crm';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { eq } from 'drizzle-orm';
import type { quoteLead } from '../contract.ts';
import { addQuote } from './quotes.ts';

/** The one party with this phone, or null; phones aren't unique, so several are for the person to choose from. */
async function phoneParty(ctx: Ctx, phone: string): Promise<string | null> {
  const [first, second] = await partiesWithPhone(ctx, phone);
  if (second !== undefined) {
    throw new AppError('choose_party', 'Several parties have this phone: choose one',
      [{ path: ['partyId'], code: 'choose_party', message: 'Choose the party' }]);
  }
  return first?.id ?? null;
}

/** POST /sales/leads/:id/quote (sales:write, and the lead within leads:write). */
export async function quoteFromLead(ctx: Ctx, { id, partyId, gstin, stateCode, name, ...quote }: In<typeof quoteLead>):
  Promise<Out<typeof quoteLead>> {
  const lead = await holdLeadToQuote(ctx, id);
  const tx = salesTx(ctx);
  const [made] = await tx.select({ id: salesQuotes.id, partyId: salesQuotes.partyId, owner: salesQuotes.createdBy }).from(salesQuotes)
    .where(eq(salesQuotes.leadId, id));
  if (made !== undefined) {
    ctx.see('sales:write', { owner: made.owner });
    return { quoteId: made.id, partyId: made.partyId, partyCreated: false };
  }
  let party = partyId ?? lead.partyId ?? (gstin === undefined ? null : await partyWithGstin(ctx, gstin)) ?? await phoneParty(ctx, lead.phone);
  const partyCreated = party === null;
  if (party === null) {
    if (!ctx.can('parties:write')) throw new AppError('forbidden', 'Adding a new customer needs parties:write');
    const known = name ?? lead.name;
    if (known === null) {
      throw new AppError('invalid_input', 'Name the customer', [{ path: ['name'], code: 'required', message: 'Name the customer' }]);
    }
    ({ id: party } = await addParty(ctx, { name: known, kinds: ['customer'], gstin: gstin ?? null, pan: null, composition: false,
      stateCode: stateCode ?? gstin?.slice(0, 2) ?? (await companyForInvoice(ctx)).stateCode, phone: lead.phone, email: lead.email,
      addressLine1: null, addressLine2: null, city: null, pincode: null }));
  }
  const { id: quoteId } = await addQuote(ctx, { ...quote, partyId: party });
  await tx.update(salesQuotes).set({ leadId: id }).where(eq(salesQuotes.id, quoteId));
  await linkLeadParty(ctx, id, party);
  await leadConverted(ctx, id, 'Quotation made');
  return { quoteId, partyId: party, partyCreated };
}
