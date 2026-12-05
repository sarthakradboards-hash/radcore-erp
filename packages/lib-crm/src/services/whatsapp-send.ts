// WhatsApp's automatic sends and template sync (ADR-013 §6, §7; RAD-202, RC-184). The send job is three steps, none holding a
// transaction open across the call: claim the message (queued becomes sending), call the Cloud API, record the answer. A call
// that may have gone but we can't tell (a timeout, a 5xx) is `unknown`, never "not sent", and never retried by itself.
// The number and account ids are settings; the token is the stored secret crm.whatsapp_access_token, read per run.
import {
  sendAnswer, templateRequest, templatesRequest, templateStates,
} from '@radcore/lib-integrations';
import {
  claimMessage, defineJob, defineSetting, finishMessage, OutboundRefused, setTemplateApprovals, storedSecret, WHATSAPP_SEND,
  WHATSAPP_TEMPLATES_SYNC, type Ctx, type JobDefinition, type Outbound, type SendResult, type Secrets,
} from '@radcore/lib-platform';
import { z } from 'zod';

const WHATSAPP_TOKEN = 'crm.whatsapp_access_token';
const phoneNumberId = defineSetting('crm.whatsapp_phone_number_id', z.string().trim().regex(/^[0-9]{0,30}$/), '', {
  label: 'WhatsApp phone number id', description: 'The id Meta gives the business number on the Cloud API (not the number itself). Empty until the number is connected.',
  input: { kind: 'text' } });
const businessAccountId = defineSetting('crm.whatsapp_business_account_id', z.string().trim().regex(/^[0-9]{0,30}$/), '', {
  label: 'WhatsApp business account id', description: 'The WhatsApp Business Account id, where the message templates live. Empty until connected.',
  input: { kind: 'text' } });

/** The crm library's settings, for apps/api's catalogue. */
export const settings = [phoneNumberId, businessAccountId];

export type WhatsappDeps = { secrets: Secrets; outbound: (credential: { scheme: string; token: string }) => Outbound };

/** What a step needs of the connection: both ids' setting and the token, read in short transactions, the token decrypted after. */
async function connection(again: (work: (ctx: Ctx) => Promise<void>) => Promise<void>, secrets: Secrets, id: typeof phoneNumberId) {
  let value = '';
  await again(async (c) => { value = c.settings.get(id); });
  let token: string | null = null;
  token = await storedSecret(async (work) => { let out: unknown; await again(async (c) => { out = await work(c); }); return out as never; }, secrets, WHATSAPP_TOKEN);
  return value === '' || token === null ? null : { id: value, token };
}

export const whatsappSendJob = ({ secrets, outbound }: WhatsappDeps): JobDefinition => defineJob(WHATSAPP_SEND,
  (ctx, { id }) => claimMessage(ctx, id),
  { afterCommit: async (m, again) => {
    if (m === null) return;
    const link = await connection(again, secrets, phoneNumberId);
    let result: SendResult;
    if (link === null) result = { kind: 'failed', code: 'not_connected' };
    else {
      const call = templateRequest(link.id, m.phone, m.template, m.language, m.params);
      result = await outbound({ scheme: 'Bearer', token: link.token }).request(call.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: call.body })
        .then((r) => sendAnswer(r.status, r.body.toString('utf8')) as SendResult,
          // A call the client refused never left; any other error may have, so its outcome isn't known.
          (e: unknown): SendResult => (e instanceof OutboundRefused ? { kind: 'failed', code: 'refused' } : { kind: 'unknown' }));
    }
    await again((c) => finishMessage(c, m.id, result));
  } });

/** The templates' approval from WhatsApp, for the templates we hold. */
export const whatsappTemplatesSyncJob = ({ secrets, outbound }: WhatsappDeps): JobDefinition => defineJob(WHATSAPP_TEMPLATES_SYNC, () => Promise.resolve(),
  { afterCommit: async (_r, again) => {
    const link = await connection(again, secrets, businessAccountId);
    if (link === null) return;
    const r = await outbound({ scheme: 'Bearer', token: link.token }).request(templatesRequest(link.id), { method: 'GET' });
    if (r.status !== 200) throw new Error(`whatsapp templates: the answer was ${String(r.status)}`);
    const states = templateStates(r.body.toString('utf8'));
    await again((c) => setTemplateApprovals(c, states));
  } });
