// WhatsApp templates and the message outbox (ADR-013 §1, §6; RAD-202), re-exported by ../contract.ts, all under
// integrations:manage. A template's approval comes from WhatsApp, never from a person. A message is queued by
// `queueMessage` (the services that send), shown here with its status, and an unknown one is sent again or marked sent.
import { idString, momentString, phoneString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

export const MESSAGE_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'unknown'] as const;
const templateName = () => z.string().trim().regex(/^[a-z][a-z0-9_]{0,59}$/, 'Lower-case letters, digits and _, as WhatsApp names it');
const language = () => z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/, 'A language code such as en or en_GB');
const params = () => z.number().int().min(0).max(10);
const taken = { '23505:ux_message_templates_name_language': { code: 'template_taken', message: 'A template with this name and language exists' } } as const;

/** GET /messages/templates: every template by name, with its approval as WhatsApp last said. */
export const listMessageTemplates = sessionContract('GET', '/messages/templates', 'integrations:manage', {
  input: z.object({}),
  output: z.object({ templates: z.array(z.object({ id: idString(), name: z.string(), language: z.string(), params: z.number().int(),
    approval: z.enum(['pending', 'approved', 'rejected']) })) }),
});

export const createMessageTemplate = sessionContract('POST', '/messages/templates', 'integrations:manage', {
  input: z.object({ name: templateName(), language: language(), params: params() }), output: z.object({ id: idString() }),
  errors: ['template_taken'], dbErrors: taken,
});

/** How many parameters it takes; its name and language are what WhatsApp has it under, so a new one is a new template. */
export const updateMessageTemplate = sessionContract('PUT', '/messages/templates/:id', 'integrations:manage', {
  input: z.object({ id: idString(), params: params() }), output: z.object({}),
});

/** Asks WhatsApp for each template's approval; the answer lands a moment later. */
export const syncMessageTemplates = sessionContract('POST', '/messages/templates/sync', 'integrations:manage', {
  input: z.object({}), output: z.object({}),
});

/** GET /messages: the latest 100, newest first, or only one status. The number is shown by its last four digits. */
export const listMessages = sessionContract('GET', '/messages', 'integrations:manage', {
  input: z.object({ status: z.enum(MESSAGE_STATUSES).optional() }),
  output: z.object({ messages: z.array(z.object({ id: idString(), template: z.string(), phone: z.string(), status: z.enum(MESSAGE_STATUSES),
    errorCode: z.string().nullable(), at: momentString() })) }),
});

/** A message to a number, as a template with its parameters, to check the connection. Refused as any send is. */
export const sendTestMessage = sessionContract('POST', '/messages/test', 'integrations:manage', {
  input: z.object({ templateId: idString(), phone: phoneString(), params: z.array(z.string().trim().min(1).max(200)).max(10) }),
  output: z.object({ id: idString() }),
  errors: ['unknown_template', 'template_not_approved', 'wrong_params', 'opted_out', 'daily_limit'],
});

/** An unknown message queued again, accepting that the first may have gone (RC-184). */
export const sendMessageAgain = sessionContract('POST', '/messages/:id/send-again', 'integrations:manage', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['not_unknown', 'opted_out'],
});

/** An unknown message recorded as sent, when the person has seen it went. */
export const markMessageSent = sessionContract('POST', '/messages/:id/mark-sent', 'integrations:manage', {
  input: z.object({ id: idString() }), output: z.object({}), errors: ['not_unknown'],
});
