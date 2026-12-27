// A quotation emailed to its party (RAD-229). The request checks it and queues the job through the outbox, so a
// rolled-back request sends nothing. The job runs as the sender, who must still have the quote within sales:write: it
// renders the printout with the customer's own address shown, logs the look, mails it after its transaction commits and
// records that it went. The payload is the quote's id, never an address.
import { getPartyById } from '@radcore/lib-accounts';
import { idString, type In, type Out } from '@radcore/lib-common';
import {
  AppError, type Ctx, defineJob, type JobContract, type JobDefinition, type Mailer, mailAccountSetUp, principalId, recordLooks, renderPdf,
} from '@radcore/lib-platform';
import { salesQuotes, salesTx } from '@radcore/db/sales';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { emailQuote } from '../contract.ts';
import { quoteModel, quotePrint } from '../print/quote.ts';
import { quoteOf } from './quotes.ts';

export const QUOTE_EMAIL: JobContract<{ quoteId: string }> = {
  name: 'sales.quote-email',
  principal: { kind: 'user', perm: 'sales:write' },
  input: z.strictObject({ quoteId: idString() }),
};

/** A second email of one quote this soon is a second click. */
const REPEAT_MS = 5 * 60_000;

const goesOut = (status: string) => status === 'sent' || status === 'accepted';

/** The party's address now, if they have one. */
const addressOf = async (ctx: Ctx, partyId: string): Promise<string | null> => (await getPartyById(ctx, { id: partyId })).email as string | null;

/** POST /sales/quotes/:id/email (sales:write). The quote's lock makes two of these take turns. */
export async function emailQuoteNow(ctx: Ctx, { id }: In<typeof emailQuote>): Promise<Out<typeof emailQuote>> {
  const quote = await quoteOf(ctx, id, 'sales:write', true);
  if (!goesOut(quote.status)) throw new AppError('wrong_status', 'Only a sent quotation is emailed');
  if (await addressOf(ctx, quote.partyId) === null) throw new AppError('no_email', 'This party has no email address: add one in Masters');
  if (!mailAccountSetUp()) throw new AppError('no_mail_account', 'No mail account is set up, so send the PDF yourself');
  const tx = salesTx(ctx);
  const [last] = await tx.select({ at: salesQuotes.emailQueuedAt, owner: salesQuotes.createdBy }).from(salesQuotes)
    .where(eq(salesQuotes.id, id));
  if (last !== undefined) ctx.see('sales:write', { owner: last.owner });
  if (last?.at != null && Date.now() - last.at.getTime() < REPEAT_MS) {
    throw new AppError('emailed_recently', 'This quotation was emailed a few minutes ago');
  }
  await tx.update(salesQuotes).set({ emailQueuedAt: new Date() }).where(eq(salesQuotes.id, id));
  await ctx.jobs.send(QUOTE_EMAIL, { quoteId: id });
  return {};
}

/** The worker's job, built at start with the mailer. A failed send is retried; past that it raises the job's alert.
 * shortcut: a crash between the send and its record mails it twice. */
export function quoteEmailJob({ mailer }: { mailer: Mailer }): JobDefinition {
  return defineJob(QUOTE_EMAIL, async (ctx, { quoteId }, { alert }) => {
    // No mail account: nothing goes, so nothing is recorded as emailed.
    if (mailer.live === false) {
      await alert(`quote ${quoteId} not emailed: no mail account is set up`);
      return null;
    }
    const quote = await quoteOf(ctx, quoteId, 'sales:write');
    // Declined or expired while it waited: not sent.
    if (!goesOut(quote.status)) return null;
    const to = await addressOf(ctx, quote.partyId);
    if (to === null) {
      await alert(`quote ${quoteId} not emailed: its party has no email address now`);
      return null;
    }
    const model = await quoteModel(ctx, quoteId, true);
    await recordLooks(ctx, quotePrint.looks?.(model) ?? []);
    return { quoteId, to, title: quotePrint.title(model), from: model.company?.legalName ?? null, number: model.number,
      blocks: quotePrint.layout(model, 'a4') };
  }, { afterCommit: async (mail, again) => {
    if (mail === null) return;
    const { quoteId, to, title, from, number, blocks } = mail;
    const content = await renderPdf(blocks, 'a4', title);
    await mailer.send({ to, subject: from === null ? title : `${title} from ${from}`,
      text: ['Please find our quotation attached.', ...(from === null ? [] : ['', from]), ''].join('\n'),
      pdf: { name: `${(number ?? 'quotation').replaceAll('/', '-')}.pdf`, content } });
    await again(async (ctx) => {
      await salesTx(ctx).update(salesQuotes).set({ emailedAt: new Date(), emailedBy: principalId(ctx.principal) })
        .where(eq(salesQuotes.id, quoteId));
    });
  } });
}
