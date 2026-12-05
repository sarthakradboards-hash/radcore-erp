// The push job (RAD-182): one alert to every device a person turned alerts on for, after the save that raised it has
// committed, never inside it. The text is only "New job" and the Service No (the architect). A device whose push service
// answers 404 or 410 has gone: its subscription is deleted. Built at the worker's start with the outbound client factory.
import { idString } from '@radcore/lib-common';
import { platformTx, pushSubscriptions } from '@radcore/db/platform';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Outbound } from './http/outbound.ts';
import { defineJob, type JobContract, type JobDefinition } from './jobs.ts';
import { encryptPush, PUSH_SECRET, vapidHeader } from './push.ts';
import type { Secrets } from './secrets.ts';
import { storedSecret, type ReadOnce } from './stored-secrets.ts';

export const PUSH_NOTIFICATION: JobContract<{ userId: string; text: string }> = {
  name: 'platform.push-notification',
  principal: { kind: 'system', name: 'push', permissions: [] },
  input: z.object({ userId: idString(), text: z.string().trim().min(1).max(12) }),
  timeoutSeconds: 60,
};

export type PushDeps = {
  secrets: Secrets;
  /** The outbound client for one send: the VAPID value is its credential, which only `Authorization` may carry. */
  outbound: (credential: { scheme: string; token: string }) => Outbound;
  /** Who the push service may contact about our messages (RFC 8292 `sub`): the public origin. */
  publicOrigin: string;
  now?: () => Date;
};

export function pushNotificationJob({ secrets, outbound, publicOrigin, now = () => new Date() }: PushDeps): JobDefinition {
  return defineJob(PUSH_NOTIFICATION, async (ctx, { userId, text }) => ({ text, devices: await platformTx(ctx).select({ id: pushSubscriptions.id,
    endpoint: pushSubscriptions.endpoint, p256dh: pushSubscriptions.p256dh, auth: pushSubscriptions.auth }).from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, userId)) }),
  { afterCommit: async ({ text, devices }, again) => {
    if (devices.length === 0) return;
    // `again` opens a transaction of its own: the key is read in one, and decrypted after it closes.
    const read: ReadOnce = async (work) => {
      let out: unknown;
      await again(async (c) => { out = await work(c); });
      return out as never;
    };
    const key = await storedSecret(read, secrets, PUSH_SECRET);
    if (key === null) return;
    const gone: string[] = [];
    const message = Buffer.from(JSON.stringify({ title: 'New job', body: text }));
    let failed = 0;
    for (const d of devices) {
      const vapid = vapidHeader(key, new URL(d.endpoint).origin, publicOrigin, now());
      let body: Buffer;
      try {
        body = encryptPush(message, d.p256dh, d.auth);
      } catch {
        gone.push(d.id); // a key that can't be used never will: the device is dropped, the others still get theirs
        continue;
      }
      const answer = await outbound({ scheme: 'vapid', token: vapid.slice('vapid '.length) }).request(d.endpoint, { method: 'POST',
        headers: { 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '3600', urgency: 'high' },
        body }).catch(() => ({ status: 599 }));
      if (answer.status === 404 || answer.status === 410) gone.push(d.id);
      else if (answer.status < 200 || answer.status > 299) failed += 1;
    }
    if (gone.length > 0) {
      await again(async (c) => { for (const id of gone) await platformTx(c).delete(pushSubscriptions).where(eq(pushSubscriptions.id, id)); });
    }
    // shortcut: a retry resends to the devices that already got it; one person's phones are few, and a repeat only rings twice.
    if (failed > 0) throw new Error(`push: ${String(failed)} of ${String(devices.length)} devices not reached`);
  } });
}
