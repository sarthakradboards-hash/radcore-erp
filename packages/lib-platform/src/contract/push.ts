// The push alert contracts (RAD-182), re-exported by ../contract.ts. Each person turns alerts on for their own devices,
// under /me, with session:read, the key every role holds. Like every contract file it imports only zod and lib-common (D5).
import { sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

/** GET /me/push/key: the public key the browser subscribes with, or null where push isn't set up (no VAPID key stored). */
export const getPushKey = sessionContract('GET', '/me/push/key', 'session:read', {
  input: z.object({}), output: z.object({ publicKey: z.string().nullable() }),
});

/** A browser's subscription as `PushSubscription.toJSON()` gives it: the address and its two keys (base64url). */
const subscription = z.object({
  endpoint: z.url().max(2000),
  p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}$/, 'Not a push key'),
  auth: z.string().regex(/^[A-Za-z0-9_-]{22}$/, 'Not a push secret'),
});

/** POST /me/push-subscriptions: this device gets the person's alerts. One for a push service we don't send to is
 * refused (`unsupported_push_service`), as is a key off the curve (`invalid_push_key`); one a device already had under another person moves to this one. */
export const savePushSubscription = sessionContract('POST', '/me/push-subscriptions', 'session:read', {
  input: subscription, output: z.object({}), errors: ['unsupported_push_service', 'invalid_push_key'],
});

/** POST /me/push-subscriptions/remove: this device stops getting the person's alerts. Their own only. */
export const removePushSubscription = sessionContract('POST', '/me/push-subscriptions/remove', 'session:read', {
  input: z.object({ endpoint: subscription.shape.endpoint }), output: z.object({}),
});
