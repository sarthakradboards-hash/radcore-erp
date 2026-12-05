// The one WhatsApp app secret the specs sign their webhooks with. Both specs store it (the secret row is shared, and workers
// run specs in parallel), so whichever stores it last stores the same value. A made-up test value, never a real secret.
export const WHATSAPP_APP_SECRET = 'e2e-whatsapp-app-secret-shared-by-the-specs';
