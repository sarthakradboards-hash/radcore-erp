// A quotation emailed to its party (RAD-229). The request checks it and queues the job through the outbox, so a
// rolled-back request sends nothing. The job runs as the sender: it reads the quote as its printout does, logs the look,
// and renders and mails the PDF after its transaction commits. The payload is the quote's id, never an address.
import { getPartyById } from '@radcore/lib-accounts';
import { idString, type In, type Out } from '@radcore/lib-common';
import { AppError, type Ctx, defineJob, type JobContract, type JobDefinition, type Mailer, recordLooks, renderPdf } from '@radcore/lib-platform';
import { z } from 'zod';
import type { emailQuote } from '../contract.ts';
import { quotePrint } from '../print/quote.ts';
import { getQuoteById } from './quotes.ts';

export const QUOTE_EMAIL: JobContract<{ quoteId: string }> = {
  name: 'sales.quote-email',
  principal: { kind: 'user', perm: 'sales:write' },
  input: z.strictObject({ quoteId: idString() }),
};

/** The party's address now, if they have one. */
const addressOf = async (ctx: Ctx, partyId: string): Promise<string | null> => (await getPartyById(ctx, { id: partyId })).email as string | null;

/** POST /sales/quotes/:id/email (sales:write). */
export async function emailQuoteNow(ctx: Ctx, { id }: In<typeof emailQuote>): Promise<Out<typeof emailQuote>> {
  const quote = await getQuoteById(ctx, { id });
  if (quote.status !== 'sent' && quote.status !== 'accepted') throw new AppError('wrong_status', 'Only a sent quotation is emailed');
  if (await addressOf(ctx, quote.partyId) === null) throw new AppError('no_email', 'This party has no email address: add one in Masters');
  await ctx.jobs.send(QUOTE_EMAIL, { quoteId: id });
  return {};
}

/** The worker's job, built at start with the mailer. A failed send is retried; past that it raises the job's alert.
 * shortcut: a crash between the send and the job's completion mails it twice. */
export function quoteEmailJob({ mailer }: { mailer: Mailer }): JobDefinition {
  return defineJob(QUOTE_EMAIL, async (ctx, { quoteId }) => {
    const model = await quotePrint.read(ctx, quoteId);
    const to = await addressOf(ctx, model.partyId);
    if (to === null) throw new Error(`quote ${quoteId}: its party has no email address now`);
    await recordLooks(ctx, quotePrint.looks?.(model) ?? []);
    return { to, title: quotePrint.title(model), from: model.company?.legalName ?? null, number: model.number,
      blocks: quotePrint.layout(model, 'a4') };
  }, { afterCommit: async ({ to, title, from, number, blocks }) => {
    const content = await renderPdf(blocks, 'a4', title);
    await mailer.send({ to, subject: from === null ? title : `${title} from ${from}`,
      text: ['Please find our quotation attached.', ...(from === null ? [] : ['', from]), ''].join('\n'),
      pdf: { name: `${(number ?? 'quotation').replaceAll('/', '-')}.pdf`, content } });
  } });
}
