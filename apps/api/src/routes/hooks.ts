// The api's webhooks (ADR-001 §8a, RAD-45): a provider's POST, checked under its stored secret and done by a job.
// Meta and WhatsApp also answer the GET handshake with the stored verify token (RAD-107).
import { googleLeadJob, metaLeadJob, whatsappMessageJob } from '@radcore/lib-crm';
import { googleLeadHook, metaLeadHook, whatsappHook } from '@radcore/lib-crm/contract';
import { googleKeyed, googleLeadCheck, hubAsks, hubChallenge, hubSignature, hubSigned, shopifySignature, shopifySigned } from '@radcore/lib-integrations';
import { defineWebhook } from '@radcore/lib-platform';
import { shopifyCancelJob, shopifyOrderJob, shopifyPaymentJob, shopifyPayoutJob, shopifyRefundJob, shopifyUpdateJob } from '@radcore/lib-sales';
import { shopifyOrdersCancelledHook, shopifyOrdersCreateHook, shopifyOrdersUpdatedHook, shopifyPayoutsPaidHook, shopifyRefundsCreateHook, shopifyTransactionsCreateHook } from '@radcore/lib-sales/contract';

export default [
  defineWebhook(googleLeadHook, googleLeadCheck, googleLeadJob, { secret: 'crm.google_lead_key', precheck: googleKeyed }),
  defineWebhook(metaLeadHook, hubSignature, metaLeadJob, { secret: 'crm.meta_app_secret', precheck: hubSigned,
    handshake: { secret: 'crm.meta_verify_token', asks: hubAsks, answer: hubChallenge } }),
  defineWebhook(whatsappHook, hubSignature, whatsappMessageJob, { secret: 'crm.whatsapp_app_secret', precheck: hubSigned,
    handshake: { secret: 'crm.whatsapp_verify_token', asks: hubAsks, answer: hubChallenge } }),
  defineWebhook(shopifyOrdersCreateHook, shopifySignature, shopifyOrderJob, { secret: 'sales.shopify_webhook_secret', precheck: shopifySigned }),
  defineWebhook(shopifyOrdersCancelledHook, shopifySignature, shopifyCancelJob, { secret: 'sales.shopify_webhook_secret', precheck: shopifySigned }),
  defineWebhook(shopifyOrdersUpdatedHook, shopifySignature, shopifyUpdateJob, { secret: 'sales.shopify_webhook_secret', precheck: shopifySigned }),
  defineWebhook(shopifyPayoutsPaidHook, shopifySignature, shopifyPayoutJob, { secret: 'sales.shopify_webhook_secret', precheck: shopifySigned }),
  defineWebhook(shopifyRefundsCreateHook, shopifySignature, shopifyRefundJob, { secret: 'sales.shopify_webhook_secret', precheck: shopifySigned }),
  defineWebhook(shopifyTransactionsCreateHook, shopifySignature, shopifyPaymentJob, { secret: 'sales.shopify_webhook_secret', precheck: shopifySigned }),
];
