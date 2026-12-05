// WhatsApp Cloud API inbound messages (RAD-107): who wrote (their WhatsApp number, digits only), their profile name,
// and what they wrote. Only text is taken; a photo or a voice note still becomes an enquiry, with no message.
import { z } from 'zod';

const PAYLOAD = z.object({
  object: z.string(),
  entry: z.array(z.object({
    changes: z.array(z.object({
      field: z.string(),
      value: z.object({
        contacts: z.array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string().optional() }).optional() })).optional(),
        messages: z.array(z.object({
          from: z.string(), id: z.string(), timestamp: z.string(), type: z.string(),
          text: z.object({ body: z.string() }).optional(),
        })).optional(),
        statuses: z.array(z.object({ id: z.string(), status: z.string(), errors: z.array(z.object({ code: z.number() })).optional() })).optional(),
      }).loose(),
    })),
  })).max(100),
});

export type WhatsappMessage = { phone: string; name: string | undefined; text: string | undefined; at: Date };

/** Each message a delivery holds; delivery receipts and status updates hold none. */
export function whatsappMessages(payload: string): WhatsappMessage[] {
  const p = PAYLOAD.parse(JSON.parse(payload));
  if (p.object !== 'whatsapp_business_account') return [];
  return p.entry.flatMap((e) => e.changes).filter((c) => c.field === 'messages').flatMap((c) => (c.value.messages ?? []).map((m) => ({
    phone: `+${m.from.replace(/\D/g, '')}`,
    name: c.value.contacts?.find((k) => k.wa_id === m.from)?.profile?.name?.trim() || undefined,
    text: m.type === 'text' ? m.text?.body : undefined,
    at: new Date(Number(m.timestamp) * 1000),
  })));
}

// RC-068: a message that is only one of these words, in any case and with its punctuation and spaces dropped. Any listed
// word stops, and only stop and unsubscribe and their Hindi forms are on the list (Sarthak, 5 Dec): "cancel", "end" or
// "quit" is an ordinary message. Counsel still reads the list (D-09). Only the customer's own START brings messages back.
const STOP = ['stop', 'stopall', 'unsubscribe', 'रुकें', 'रुको', 'रोको', 'बंद', 'बंदकरो', 'स्टॉप', 'अनसब्सक्राइब'];
const START = ['start', 'unstop', 'subscribe', 'optin', 'शुरू', 'शुरूकरो', 'चालू', 'स्टार्ट'];

/** Whether a message asks to stop or to start WhatsApp messages; anything else, or a longer text, asks nothing. */
export function optKeyword(text: string | undefined): 'stop' | 'start' | undefined {
  const word = (text ?? '').toLowerCase().replace(/[\s\p{P}]/gu, '');
  return STOP.includes(word) ? 'stop' : START.includes(word) ? 'start' : undefined;
}

export type WhatsappStatus = { id: string; status: 'sent' | 'delivered' | 'read' | 'failed'; code: string | null };

/** The status updates a delivery holds, for messages we sent (the id the send returned); other statuses are dropped. */
export function whatsappStatuses(payload: string): WhatsappStatus[] {
  const p = PAYLOAD.parse(JSON.parse(payload));
  if (p.object !== 'whatsapp_business_account') return [];
  return p.entry.flatMap((e) => e.changes).filter((c) => c.field === 'messages').flatMap((c) => c.value.statuses ?? []).flatMap((s) =>
    s.status === 'sent' || s.status === 'delivered' || s.status === 'read' || s.status === 'failed'
      ? [{ id: s.id, status: s.status, code: s.errors?.[0] === undefined ? null : String(s.errors[0].code) }] : []);
}

export const WHATSAPP_ORIGIN = 'https://graph.facebook.com';
const GRAPH = `${WHATSAPP_ORIGIN}/v21.0`;

/** The Cloud API call that sends one template message: the number it sends from, the number it goes to (E.164) and the
 * template's body parameters, in order. The token goes in Authorization, never here. */
export const templateRequest = (phoneNumberId: string, to: string, name: string, language: string, params: readonly string[]) => ({
  url: `${GRAPH}/${encodeURIComponent(phoneNumberId)}/messages`,
  body: JSON.stringify({ messaging_product: 'whatsapp', to: to.replace(/\D/g, ''), type: 'template', template: { name, language: { code: language },
    ...(params.length === 0 ? {} : { components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] }) } }),
});

/** What a send's answer means (RC-184): an id is sent; a clear refusal (4xx) is failed with WhatsApp's code; anything else,
 * a 5xx or a body with no id, is unknown, since the message may have gone. */
export function sendAnswer(status: number, body: string): { kind: 'sent'; id: string } | { kind: 'failed'; code: string } | { kind: 'unknown' } {
  const json = (() => { try { return z.looseObject({ messages: z.array(z.object({ id: z.string() })).optional(),
    error: z.looseObject({ code: z.number().optional() }).optional() }).parse(JSON.parse(body)); } catch { return null; } })();
  const id = json?.messages?.[0]?.id;
  if (status >= 200 && status < 300) return id === undefined ? { kind: 'unknown' } : { kind: 'sent', id };
  if (status >= 400 && status < 500) return { kind: 'failed', code: String(json?.error?.code ?? status) };
  return { kind: 'unknown' };
}

/** The templates and approval states a template-list answer holds, for the sync. */
export function templateStates(body: string): { name: string; language: string; approval: 'pending' | 'approved' | 'rejected' }[] {
  const list = z.object({ data: z.array(z.object({ name: z.string(), language: z.string(), status: z.string() })) }).parse(JSON.parse(body));
  return list.data.map((t) => ({ name: t.name, language: t.language,
    approval: t.status === 'APPROVED' ? 'approved' : t.status === 'REJECTED' || t.status === 'DISABLED' ? 'rejected' : 'pending' }));
}

export const templatesRequest = (businessAccountId: string) => `${GRAPH}/${encodeURIComponent(businessAccountId)}/message_templates?fields=name,language,status&limit=200`;
