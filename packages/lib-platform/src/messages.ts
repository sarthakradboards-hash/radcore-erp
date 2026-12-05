// WhatsApp messages sent by RadCore itself (ADR-013 §1, §6; RAD-202, RC-184, RC-211). `queueMessage` checks the template,
// the opt-out and the user's daily limit, inserts the row in the caller's transaction and queues the send job, which is
// lib-crm's (it alone holds the WhatsApp client). A message goes queued, sending, sent, delivered, read, or to failed (with
// WhatsApp's code) or unknown: a call whose outcome isn't known is never "not sent" and never sent again by itself.
import { maskOf, indiaTimeToMoment, normalisePhone, type In, type Out } from '@radcore/lib-common';
import { messageTemplates, outboundMessages, platformTx } from '@radcore/db/platform';
import { and, count, desc, eq, gte, lt } from 'drizzle-orm';
import { z } from 'zod';
import type { createMessageTemplate, listMessages, listMessageTemplates, markMessageSent, sendMessageAgain, sendTestMessage,
  syncMessageTemplates, updateMessageTemplate } from './contract/messages.ts';
import type { Ctx } from './ctx.ts';
import { principalId, today } from './ctx.ts';
import { defineSetting } from './define-setting.ts';
import { AppError, found, insertOne } from './errors.ts';
import { refuseIfOptedOut } from './message-optouts.ts';
import { scheduledJob, type JobContract, type JobMeta } from './jobs.ts';
import { idString } from '@radcore/lib-common';

/** Each person's WhatsApp sends in one India day (RC-211): past it, a send is refused. Automatic sends by the system aren't counted. */
export const whatsappDailyLimit = defineSetting('platform.whatsapp_daily_limit', z.number().int().min(1).max(5000), 200, {
  label: 'WhatsApp messages a person can send a day',
  description: 'The most WhatsApp messages one person’s actions may send in a day; the system’s own sends aren’t counted.',
  input: { kind: 'integer' },
});

/** The send job, lib-crm's: it works on one outbound message. It never retries by itself: a send can't be repeated safely. */
export const WHATSAPP_SEND: JobContract<{ id: string }> = {
  name: 'crm.whatsapp-send', principal: { kind: 'system', name: 'whatsapp-send', permissions: [] }, input: z.object({ id: idString() }),
  retries: 0, timeoutSeconds: 60,
};
/** Asks WhatsApp for each template's approval. */
export const WHATSAPP_TEMPLATES_SYNC: JobContract<object> = {
  name: 'crm.whatsapp-templates-sync', principal: { kind: 'system', name: 'whatsapp-templates', permissions: [] }, input: z.object({}),
  retries: 1, timeoutSeconds: 60, oneAtATime: true,
};

/** Sending for this long, a message's outcome is unknown: the job died or its answer was lost (RC-184). */
const SENDING_STUCK_MS = 10 * 60_000;
export const messagesStuckWatch = scheduledJob('messages-stuck', '*/15 * * * *');

/** Moves each message left in `sending` too long to unknown, never to "not sent", and says so. */
export async function watchStuckMessages(ctx: Ctx, _input: object | null, { alert }: JobMeta): Promise<void> {
  const moved = await platformTx(ctx).update(outboundMessages).set({ status: 'unknown' })
    .where(and(eq(outboundMessages.status, 'sending'), lt(outboundMessages.sendingAt, new Date(Date.now() - SENDING_STUCK_MS))))
    .returning({ id: outboundMessages.id });
  if (moved.length > 0) await alert(`${String(moved.length)} WhatsApp message${moved.length === 1 ? '' : 's'} left sending for over 10 minutes: now unknown, to send again or mark sent`);
}

export type NewMessage = Readonly<{
  /** The template's name; its language is `en` unless given. */
  template: string;
  language?: string;
  /** Any form of the number: stored as E.164. */
  phone: string;
  params: readonly string[];
  /** The record it concerns, shown with it. */
  about?: Readonly<{ table: string; id: string }>;
}>;

async function queue(ctx: Ctx, templateId: string, anyPhone: string, params: readonly string[], about?: NewMessage['about']): Promise<string> {
  const phone = normalisePhone(anyPhone);
  if (phone === undefined) throw new AppError('invalid_input', 'Enter a valid phone number');
  const tx = platformTx(ctx);
  const [t] = await tx.select({ name: messageTemplates.name, params: messageTemplates.params, approval: messageTemplates.approval })
    .from(messageTemplates).where(eq(messageTemplates.id, templateId));
  if (t === undefined) throw new AppError('unknown_template', 'There is no such template');
  if (t.approval !== 'approved') throw new AppError('template_not_approved', `The template ${t.name} isn’t approved by WhatsApp`);
  if (params.length !== t.params) throw new AppError('wrong_params', `The template ${t.name} takes ${String(t.params)} parameters`);
  await refuseIfOptedOut(ctx, phone);
  if (ctx.principal.kind === 'user') {
    const since = new Date(indiaTimeToMoment(`${today()}T00:00`));
    const [{ n = 0 } = {}] = await tx.select({ n: count() }).from(outboundMessages)
      .where(and(eq(outboundMessages.createdBy, principalId(ctx.principal)), gte(outboundMessages.createdAt, since)));
    if (n >= ctx.settings.get(whatsappDailyLimit)) throw new AppError('daily_limit', 'You’ve reached today’s limit of WhatsApp messages');
  }
  const { id } = await insertOne(tx.insert(outboundMessages).values({ templateId, phone, params: [...params],
    aboutTable: about?.table ?? null, aboutId: about?.id ?? null }).returning({ id: outboundMessages.id }));
  await ctx.jobs.send(WHATSAPP_SEND, { id });
  return id;
}

/** Queues a template message in the caller's transaction (a rollback sends nothing). Refused when the template isn't approved,
 * the number has opted out (M7-06), or the person has sent today's limit. */
export async function queueMessage(ctx: Ctx, m: NewMessage): Promise<{ id: string }> {
  const [t] = await platformTx(ctx).select({ id: messageTemplates.id }).from(messageTemplates)
    .where(and(eq(messageTemplates.name, m.template), eq(messageTemplates.language, m.language ?? 'en')));
  if (t === undefined) throw new AppError('unknown_template', `There is no template ${m.template}`);
  return { id: await queue(ctx, t.id, m.phone, m.params, m.about) };
}

export async function messageTemplatesOf(ctx: Ctx): Promise<Out<typeof listMessageTemplates>> {
  const rows = await platformTx(ctx).select({ id: messageTemplates.id, name: messageTemplates.name, language: messageTemplates.language,
    params: messageTemplates.params, approval: messageTemplates.approval }).from(messageTemplates).orderBy(messageTemplates.name, messageTemplates.language);
  return { templates: rows.map((r) => ({ ...r, approval: r.approval as 'pending' | 'approved' | 'rejected' })) };
}

export async function addMessageTemplate(ctx: Ctx, input: In<typeof createMessageTemplate>): Promise<Out<typeof createMessageTemplate>> {
  return insertOne(platformTx(ctx).insert(messageTemplates).values(input).returning({ id: messageTemplates.id }));
}

export async function changeMessageTemplate(ctx: Ctx, { id, params }: In<typeof updateMessageTemplate>): Promise<Out<typeof updateMessageTemplate>> {
  await found(platformTx(ctx).update(messageTemplates).set({ params }).where(eq(messageTemplates.id, id)).returning({ id: messageTemplates.id }),
    'There is no such template');
  return {};
}

export async function syncTemplates(ctx: Ctx): Promise<Out<typeof syncMessageTemplates>> {
  await ctx.jobs.send(WHATSAPP_TEMPLATES_SYNC, {});
  return {};
}

export async function messagesOf(ctx: Ctx, { status }: In<typeof listMessages>): Promise<Out<typeof listMessages>> {
  const rows = await platformTx(ctx).select({ id: outboundMessages.id, template: messageTemplates.name, phone: outboundMessages.phone,
    status: outboundMessages.status, errorCode: outboundMessages.errorCode, at: outboundMessages.updatedAt })
    .from(outboundMessages).innerJoin(messageTemplates, eq(messageTemplates.id, outboundMessages.templateId))
    .where(status === undefined ? undefined : eq(outboundMessages.status, status)).orderBy(desc(outboundMessages.updatedAt), desc(outboundMessages.id)).limit(100);
  return { messages: rows.map((r) => ({ ...r, phone: maskOf(r.phone, 'last4').masked, status: r.status as Out<typeof listMessages>['messages'][number]['status'],
    at: r.at.toISOString() })) };
}

export async function sendTest(ctx: Ctx, { templateId, phone, params }: In<typeof sendTestMessage>): Promise<Out<typeof sendTestMessage>> {
  return { id: await queue(ctx, templateId, phone, params) };
}

async function unknownOne(ctx: Ctx, id: string) {
  const m = await found(platformTx(ctx).select({ status: outboundMessages.status, phone: outboundMessages.phone }).from(outboundMessages)
    .where(eq(outboundMessages.id, id)).for('update'), 'There is no such message');
  if (m.status !== 'unknown') throw new AppError('not_unknown', 'Only a message whose outcome is unknown can be sent again or marked sent');
  return m;
}

export async function resendMessage(ctx: Ctx, { id }: In<typeof sendMessageAgain>): Promise<Out<typeof sendMessageAgain>> {
  const m = await unknownOne(ctx, id);
  await refuseIfOptedOut(ctx, m.phone);
  await platformTx(ctx).update(outboundMessages).set({ status: 'queued', errorCode: null }).where(eq(outboundMessages.id, id));
  await ctx.jobs.send(WHATSAPP_SEND, { id });
  return {};
}

export async function markSent(ctx: Ctx, { id }: In<typeof markMessageSent>): Promise<Out<typeof markMessageSent>> {
  await unknownOne(ctx, id);
  await platformTx(ctx).update(outboundMessages).set({ status: 'sent' }).where(eq(outboundMessages.id, id));
  return {};
}

// How far each status is along; failed is a way out of anything before delivery.
const RANK = { queued: 0, sending: 1, unknown: 1, sent: 2, failed: 2, delivered: 3, read: 4 } as const;
type Status = keyof typeof RANK;

/** A status WhatsApp reports for a message it named (the send's own id): it only moves forward, so a late `sent` after
 * `read` changes nothing, and a failure after delivery isn't taken. A status for an id we don't hold is dropped. */
export async function applyMessageStatus(ctx: Ctx, providerId: string, status: 'sent' | 'delivered' | 'read' | 'failed', errorCode: string | null): Promise<void> {
  const tx = platformTx(ctx);
  const [m] = await tx.select({ id: outboundMessages.id, status: outboundMessages.status }).from(outboundMessages)
    .where(eq(outboundMessages.providerId, providerId)).for('update');
  if (m === undefined) return;
  const now = RANK[m.status as Status];
  const next = RANK[status];
  const moves = status === 'failed' ? now <= 2 && m.status !== 'failed' : next > now;
  if (moves) await tx.update(outboundMessages).set({ status, errorCode: status === 'failed' ? errorCode : null }).where(eq(outboundMessages.id, m.id));
}

export type ToSend = Readonly<{ id: string; phone: string; template: string; language: string; params: readonly string[] }>;

/** The send job's first step: a queued message becomes `sending` and is handed over; any other is left alone, so a job run
 * twice for one message sends it once. */
export async function claimMessage(ctx: Ctx, id: string): Promise<ToSend | null> {
  const tx = platformTx(ctx);
  const [m] = await tx.select({ status: outboundMessages.status, phone: outboundMessages.phone, params: outboundMessages.params,
    templateId: outboundMessages.templateId }).from(outboundMessages).where(eq(outboundMessages.id, id)).for('update');
  if (m === undefined || m.status !== 'queued') return null;
  await tx.update(outboundMessages).set({ status: 'sending', sendingAt: new Date() }).where(eq(outboundMessages.id, id));
  const t = await found(tx.select({ name: messageTemplates.name, language: messageTemplates.language }).from(messageTemplates).where(eq(messageTemplates.id, m.templateId)), 'There is no such template');
  return { id, phone: m.phone, template: t.name, language: t.language, params: m.params };
}

export type SendResult = { kind: 'sent'; id: string } | { kind: 'failed'; code: string } | { kind: 'unknown' };

/** The send job's last step: what the call came to (RC-184). Only a message still `sending` takes it: one the stuck watch
 * made unknown keeps that, and the answer's id is kept so the status webhooks find it. */
export async function finishMessage(ctx: Ctx, id: string, result: SendResult): Promise<void> {
  const tx = platformTx(ctx);
  const [m] = await tx.select({ status: outboundMessages.status }).from(outboundMessages).where(eq(outboundMessages.id, id)).for('update');
  if (m === undefined) return;
  const open = m.status === 'sending' || m.status === 'unknown';
  if (result.kind === 'sent') await tx.update(outboundMessages).set({ providerId: result.id, ...(open ? { status: 'sent' } : {}) }).where(eq(outboundMessages.id, id));
  else if (open) await tx.update(outboundMessages).set(result.kind === 'failed' ? { status: 'failed', errorCode: result.code } : { status: 'unknown' }).where(eq(outboundMessages.id, id));
}

/** The sync job's write: each known template takes WhatsApp's word on its approval; templates we don't hold are left out. */
export async function setTemplateApprovals(ctx: Ctx, states: readonly { name: string; language: string; approval: 'pending' | 'approved' | 'rejected' }[]): Promise<void> {
  for (const t of states) {
    await platformTx(ctx).update(messageTemplates).set({ approval: t.approval })
      .where(and(eq(messageTemplates.name, t.name), eq(messageTemplates.language, t.language)));
  }
}
