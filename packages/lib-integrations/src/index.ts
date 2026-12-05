// lib-integrations (ADR-001 §3, §8a): outside services' clients, payload parsers and signature checks. It knows no
// RadCore module: the owning library acts on what it parses.
export { googleKeyed, googleLeadCheck, parseGoogleLead, type GoogleLead } from './google.ts';
export { hubAsks, hubChallenge, hubSignature, hubSigned, sameSecret } from './hub.ts';
export { fakeGraph } from './fake-graph.ts';
export { GRAPH_ORIGIN, GRAPH_VERSION, leadgenNotices, parseMetaLead, parseMetaLeads, parseMetaToken, type LeadgenNotice, type MetaLead, type MetaToken } from './meta.ts';
export { parseShopifyOrder, parseShopifyPayout, parseShopifyRefund, parseShopifyTransaction, shopifySigned, shopifySignature, type ShopifyOrder, type ShopifyPayout, type ShopifyRefund, type ShopifyTransaction } from './shopify.ts';
export { MAIL_MAX_ATTACHMENTS, MAIL_MAX_BYTES, mailResolver, statementMail, type MailResolver, type StatementAttachment, type StatementMail } from './statement-mail.ts';
export { TURNSTILE_ORIGIN, TURNSTILE_TEST_SECRETS, turnstilePasses, turnstileSecretFor } from './turnstile.ts';
export {
  optKeyword, sendAnswer, templateRequest, templatesRequest, templateStates, WHATSAPP_ORIGIN, whatsappMessages, whatsappStatuses, type WhatsappMessage,
  type WhatsappStatus,
} from './whatsapp.ts';
