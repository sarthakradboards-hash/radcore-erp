// A person's own push devices (RAD-182), under /me: the public key to subscribe with, and saving and removing a device.
import { platformTx, pushSubscriptions } from '@radcore/db/platform';
import type { In, Out } from '@radcore/lib-common';
import { and, eq } from 'drizzle-orm';
import type { getPushKey, removePushSubscription, savePushSubscription } from './contract/push.ts';
import type { Ctx } from './ctx.ts';
import { AppError } from './errors.ts';
import type { BeforeDeps } from './route.ts';
import { isPushKey, PUSH_ORIGINS, PUSH_SECRET, vapidPublicKey } from './push.ts';
import { storedSecret } from './stored-secrets.ts';

/** The route's `before`: the stored private key is decrypted outside any transaction, and only its public half is kept. */
export async function pushKeyBefore(_input: unknown, { read, secrets }: BeforeDeps): Promise<string | null> {
  const key = await storedSecret(read, secrets, PUSH_SECRET);
  return key === null ? null : vapidPublicKey(key);
}

/** GET /me/push/key. */
export const pushKey = (_ctx: Ctx, _input: In<typeof getPushKey>, { before }: { before: string | null }): Promise<Out<typeof getPushKey>> =>
  Promise.resolve({ publicKey: before });

const me = (ctx: Ctx): string => {
  if (ctx.principal.kind !== 'user') throw new AppError('forbidden', 'Only a signed-in person has devices');
  return ctx.principal.userId;
};

/** POST /me/push-subscriptions. */
export async function addPushSubscription(ctx: Ctx, input: In<typeof savePushSubscription>): Promise<Out<typeof savePushSubscription>> {
  const userId = me(ctx);
  if (!(PUSH_ORIGINS as readonly string[]).includes(new URL(input.endpoint).origin)) {
    throw new AppError('unsupported_push_service', 'Alerts can’t be sent to this browser’s push service',
      [{ path: ['endpoint'], code: 'unsupported_push_service', message: 'Use Chrome, Firefox or Safari for phone alerts' }]);
  }
  if (!isPushKey(input.p256dh)) {
    throw new AppError('invalid_push_key', 'This device’s push key isn’t valid', [{ path: ['p256dh'], code: 'invalid_push_key', message: 'Turn alerts on again' }]);
  }
  await platformTx(ctx).insert(pushSubscriptions).values({ userId, ...input })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId, p256dh: input.p256dh, auth: input.auth } });
  return {};
}

/** POST /me/push-subscriptions/remove. */
export async function deletePushSubscription(ctx: Ctx, { endpoint }: In<typeof removePushSubscription>): Promise<Out<typeof removePushSubscription>> {
  await platformTx(ctx).delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, me(ctx)), eq(pushSubscriptions.endpoint, endpoint)));
  return {};
}
