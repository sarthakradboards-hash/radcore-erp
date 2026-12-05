// lib-sales's jobs (ADR-001 §8): the own Shopify store's order webhooks (RAD-197).
import { shopifyCancelJob, shopifyOrderJob, shopifyPaymentJob, takeShopifyCancel, takeShopifyOrder, takeShopifyTransaction } from '@radcore/lib-sales';
import { defineWebhookJob } from '@radcore/lib-platform';

export default [defineWebhookJob(shopifyOrderJob, takeShopifyOrder), defineWebhookJob(shopifyCancelJob, takeShopifyCancel),
  defineWebhookJob(shopifyPaymentJob, takeShopifyTransaction)];
