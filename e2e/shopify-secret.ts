// The one webhook secret every Shopify journey stores under sales.shopify_webhook_secret: specs run in parallel workers on one
// database, so a secret each made for itself would overwrite the others' and fail their signatures. A synthetic value, no real shop.
export const SHOPIFY_SECRET = 'e2e-shopify-webhook-secret-0123456789abcdef';
