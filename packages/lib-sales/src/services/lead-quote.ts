// A lead quoted (BRD AC-04, RAD-229): its party found in Masters or made there, a draft quote for them, the lead
// converted. The lead's row lock makes two of these take turns, so one lead makes one party and one quote;
// ux_sales_quotes_live_lead backs that. A declined or expired quote isn't live, so the
// lead can be quoted again.
import { salesQuotes, salesTx } from '@radcore/db/sales';
import { addParty, companyForInvoice, partiesWithPhone, samePerson, partyWithGstin } from '@radcore/lib-accounts';
import type { In, Out } from '@radcore/lib-common';
import { holdLeadToQuote, leadConverted, linkLeadParty } from '@radcore/lib-crm';
import { AppError, type Ctx } from '@radcore/lib-platform';
import { and, eq, inArray } from 'drizzle-orm';
import type { getB2cLimit, quoteLead } from '../contract.ts';
import { B2C_DETAILS_BASIS, B2C_DETAILS_LIMIT } from './invoice-post.ts';
import { needsBuyerDetails } from './invoice-rules.ts';
import { addQuote, getQuoteById } from './quotes.ts';

/** GET /sales/b2c-limit (sales:read). */
export const b2cLimit = (ctx: Ctx): Promise<Out<typeof getB2cLimit>> => Promise.resolve({ limit: ctx.settings.get(B2C_DETAILS_LIMIT), basis: ctx.settings.get(B2C_DETAILS_BASIS) });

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
export async function quoteFromLead(ctx: Ctx, { id, partyId, gstin, stateCode, name, addressLine1, city, pincode, ...quote }: In<typeof quoteLead>):
  Promise<Out<typeof quoteLead>> {
  const lead = await holdLeadToQuote(ctx, id);
  const tx = salesTx(ctx);
  const [made] = await tx.select({ id: salesQuotes.id, partyId: salesQuotes.partyId, owner: salesQuotes.createdBy }).from(salesQuotes)
    .where(and(eq(salesQuotes.leadId, id), inArray(salesQuotes.status, ['draft', 'sent', 'accepted'])));
  if (made !== undefined) {
    ctx.see('sales:write', { owner: made.owner });
    return { quoteId: made.id, partyId: made.partyId, partyCreated: false, existing: true };
  }
  const holder = gstin === undefined ? null : await partyWithGstin(ctx, gstin);
  // A lead of a record since merged is quoted to the customer kept (D-073).
  const linked = lead.partyId === null ? null : (await samePerson(ctx, lead.partyId)).person;
  let party = partyId ?? linked ?? holder ?? await phoneParty(ctx, lead.phone);
  // A typed GSTIN is never dropped silently: a party found that doesn't hold it is for the person to choose.
  if (partyId === undefined && gstin !== undefined && party !== null && party !== holder) {
    throw new AppError('choose_party', 'The party found doesn’t have this GSTIN: choose one',
      [{ path: ['partyId'], code: 'choose_party', message: 'Choose the party' }]);
  }
  const partyCreated = party === null;
  if (party === null) {
    if (!ctx.can('parties:write')) throw new AppError('forbidden', 'You can’t add a new customer. Ask an admin if you need to.');
    const known = name ?? lead.name;
    if (known === null) {
      throw new AppError('invalid_input', 'Name the customer', [{ path: ['name'], code: 'required', message: 'Name the customer' }]);
    }
    ({ id: party } = await addParty(ctx, { name: known, kinds: ['customer'], gstin: gstin ?? null, pan: null, composition: false,
      stateCode: stateCode ?? gstin?.slice(0, 2) ?? (await companyForInvoice(ctx)).stateCode, phone: lead.phone, email: lead.email,
      addressLine1: addressLine1 ?? null, addressLine2: null, city: city ?? null, pincode: pincode ?? null }));
  }
  const { id: quoteId } = await addQuote(ctx, { ...quote, partyId: party });
  // Rule 46, as the invoice judges it (needsBuyerDetails, the same limit and basis): a new unregistered customer on a quote this size
  // is named with their address now, not refused at the invoice. The transaction rolls the party and quote back.
  if (partyCreated && gstin === undefined && (addressLine1 === undefined || city === undefined || pincode === undefined)) {
    const { amounts } = await getQuoteById(ctx, { id: quoteId });
    if (amounts.total !== null && needsBuyerDetails({ total: amounts.total, taxable: amounts.taxable }, ctx.settings.get(B2C_DETAILS_LIMIT), ctx.settings.get(B2C_DETAILS_BASIS))) {
      const missing = { addressLine1, city, pincode };
      throw new AppError('buyer_details_required', 'A quote this size names its buyer: add their address, city and PIN code',
        Object.entries(missing).filter(([, v]) => v === undefined)
          .map(([path]) => ({ path: [path], code: 'buyer_details_required', message: 'Needed: a quote this size names its buyer’s address, city and PIN code' })));
    }
  }
  await tx.update(salesQuotes).set({ leadId: id }).where(eq(salesQuotes.id, quoteId));
  await linkLeadParty(ctx, id, party);
  await leadConverted(ctx, id, 'Quotation made', true);
  return { quoteId, partyId: party, partyCreated, existing: false };
}
