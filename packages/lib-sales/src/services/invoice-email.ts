// An invoice emailed to its party (RAD-263): the private link WhatsApp sends, not a file. The request checks it and queues the job
// through the outbox, so a rolled-back request sends nothing. The job runs as the sender, who must still hold invoices:share on
// the invoice: it makes the link in its transaction and mails it after that commits. The payload is the invoice's id, never an
// address or a token; the token is in the mail and nowhere else.
import { getPartyById } from '@radcore/lib-accounts';
import { idString, type In, type Out } from '@radcore/lib-common';
import {
  AppError, type Ctx, defineJob, type JobContract, type JobDefinition, type Mailer, mailAccountSetUp, principalId, revokeLink,
  wrongStatus,
} from '@radcore/lib-platform';
import { invoiceEmails, salesTx } from '@radcore/db/sales';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { emailInvoice } from '../contract.ts';
import { shareInvoiceLink } from './invoice-links.ts';
import { invoiceOf } from './invoices.ts';

export const INVOICE_EMAIL: JobContract<{ invoiceId: string }> = {
  name: 'sales.invoice-email',
  principal: { kind: 'user', perm: 'invoices:share' },
  input: z.strictObject({ invoiceId: idString() }),
};

/** A second email of one invoice this soon is a second click. */
const REPEAT_MS = 5 * 60_000;

/** The party's address now, if they have one. */
const addressOf = async (ctx: Ctx, partyId: string): Promise<string | null> => (await getPartyById(ctx, { id: partyId })).email as string | null;
const emailOf = async (ctx: Ctx, invoiceId: string) =>
  (await salesTx(ctx).select().from(invoiceEmails).where(eq(invoiceEmails.invoiceId, invoiceId)))[0];

/** POST /sales/invoices/:id/email (invoices:share). The invoice's lock makes two of these take turns. */
export async function emailInvoiceNow(ctx: Ctx, { id }: In<typeof emailInvoice>): Promise<Out<typeof emailInvoice>> {
  const invoice = await invoiceOf(ctx, id, 'invoices:share', true);
  if (invoice.status !== 'posted') throw wrongStatus('invoice', invoice.status, 'emailed');
  if (await addressOf(ctx, invoice.partyId) === null) throw new AppError('no_email', 'This party has no email address: add one in Masters');
  if (!mailAccountSetUp()) throw new AppError('no_mail_account', 'No mail account is set up, so send the link yourself');
  const last = await emailOf(ctx, id);
  if (last !== undefined && Date.now() - last.queuedAt.getTime() < REPEAT_MS) {
    throw new AppError('emailed_recently', 'This invoice was emailed a few minutes ago');
  }
  // An email that went out keeps its link open: the customer has it. An unsent try's link is left for the job to stop.
  const wentOut = last?.emailedAt != null && last.emailedAt >= last.queuedAt;
  const set = { queuedAt: new Date(), linkId: wentOut ? null : last?.linkId ?? null };
  await salesTx(ctx).insert(invoiceEmails).values({ invoiceId: id, ...set }).onConflictDoUpdate({ target: invoiceEmails.invoiceId, set });
  await ctx.jobs.send(INVOICE_EMAIL, { invoiceId: id });
  return {};
}

/** The worker's job, built at start with the mailer and PUBLIC_ORIGIN. A failed send stops its link and is retried with a new
 * one; past that it raises the job's alert. shortcut: a crash, or a failed write of the record, between the send and its record
 * mails it twice and stops the first mail's link. */
export function invoiceEmailJob({ mailer, publicOrigin }: { mailer: Mailer; publicOrigin: string }): JobDefinition {
  return defineJob(INVOICE_EMAIL, async (ctx, { invoiceId }, { alert }) => {
    // No mail account: nothing goes, so no link is made and nothing is recorded as emailed.
    if (mailer.live === false) {
      await alert(`invoice ${invoiceId} not emailed: no mail account is set up`);
      return null;
    }
    const invoice = await invoiceOf(ctx, invoiceId, 'invoices:share', true);
    const row = await emailOf(ctx, invoiceId);
    // Cancelled while it waited, or already gone out: nothing is sent.
    if (invoice.status !== 'posted' || row === undefined || (row.emailedAt !== null && row.emailedAt >= row.queuedAt)) return null;
    const to = await addressOf(ctx, invoice.partyId);
    if (to === null) {
      await alert(`invoice ${invoiceId} not emailed: its party has no email address now`);
      return null;
    }
    // The link of an earlier try that didn't go out is stopped.
    if (row.linkId !== null) await revokeLink(ctx, row.linkId);
    const link = await shareInvoiceLink(ctx, { id: invoiceId });
    await salesTx(ctx).update(invoiceEmails).set({ linkId: link.id }).where(eq(invoiceEmails.invoiceId, invoiceId));
    return { invoiceId, linkId: link.id, to, number: invoice.number, from: invoice.issuerLegalName, url: `${publicOrigin}${link.path}` };
  }, { afterCommit: async (mail, again) => {
    if (mail === null) return;
    const { invoiceId, linkId, to, number, from, url } = mail;
    try {
      await mailer.send({ to, subject: from === null ? `Invoice ${number}` : `Invoice ${number} from ${from}`,
        text: [`Your invoice ${number} is ready. Open it with this link, which is only for you:`, '', url,
          ...(from === null ? [] : ['', from]), ''].join('\n') });
    } catch {
      // Nobody has this link, so it doesn't stay open, whether or not another try follows.
      await again((ctx) => revokeLink(ctx, linkId));
      // Never the mailer's own error: it can repeat the link.
      throw new Error(`invoice ${invoiceId} email was not sent`);
    }
    await again(async (ctx) => {
      await salesTx(ctx).update(invoiceEmails).set({ emailedAt: new Date(), emailedBy: principalId(ctx.principal) })
        .where(eq(invoiceEmails.invoiceId, invoiceId));
    });
  } });
}
