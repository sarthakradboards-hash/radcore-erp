// Web Push to a phone or browser (RAD-182, the architect's ruling): RFC 8291 message encryption (aes128gcm) and RFC 8292
// VAPID, on node:crypto alone. The `web-push` package is MPL-2.0, which ADR-003 §5 allows only for dev-only packages.
// The payload is only "New job" and the Service No. The private key is `platform.vapid_private_key` in
// integration_secrets (base64url, 32 bytes); the public key is derived from it and served to the browser.
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';

/** The push services we send to: exact origins, as the outbound client checks them (ADR-002 L8). A subscription to any
 * other is refused when it is saved. shortcut: Edge's Windows service (*.notify.windows.com) is a wildcard, so not here. */
export const PUSH_ORIGINS = ['https://fcm.googleapis.com', 'https://updates.push.services.mozilla.com', 'https://web.push.apple.com'] as const;
export const PUSH_SECRET = 'platform.vapid_private_key';

const RECORD_SIZE = 4096;
// One record: the padding delimiter (1 byte) and the GCM tag (16) leave this much for the message.
const MAX_MESSAGE = RECORD_SIZE - 17;
const info = (text: string) => Buffer.concat([Buffer.from(text), Buffer.from([0])]);
const hkdf = (salt: Buffer, ikm: Buffer, text: Buffer, length: number) => Buffer.from(hkdfSync('sha256', ikm, salt, text, length));
const b64u = (b: Buffer) => b.toString('base64url');

/** The public key (65 bytes, uncompressed, base64url) of a VAPID private key (32 bytes, base64url). */
export function vapidPublicKey(privateKey: string): string {
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(privateKey, 'base64url'));
  return b64u(ecdh.getPublicKey());
}

/** What a test may fix: the sender's one-time key and the salt, which are random in use. */
export type EncryptFixed = { senderPrivate?: Buffer; salt?: Buffer };

/**
 * RFC 8291 §3.4 and RFC 8188: `message` as one aes128gcm record for the subscription's key (`p256dh`, 65 bytes
 * base64url) and `auth` secret (16 bytes base64url). The body is the 86-byte header (salt, record size, sender key) then
 * the ciphertext.
 */
export function encryptPush(message: Buffer, p256dh: string, auth: string, fixed: EncryptFixed = {}): Buffer {
  if (message.length > MAX_MESSAGE) throw new RangeError('push message is too long for one record');
  const receiver = Buffer.from(p256dh, 'base64url');
  const authSecret = Buffer.from(auth, 'base64url');
  if (receiver.length !== 65 || receiver[0] !== 4 || authSecret.length !== 16) throw new RangeError('not a push subscription key');
  const sender = createECDH('prime256v1');
  if (fixed.senderPrivate === undefined) sender.generateKeys();
  else sender.setPrivateKey(fixed.senderPrivate);
  const senderPublic = sender.getPublicKey();
  const salt = fixed.salt ?? randomBytes(16);
  const ikm = hkdf(authSecret, sender.computeSecret(receiver),
    Buffer.concat([info('WebPush: info'), receiver, senderPublic]), 32);
  const cek = hkdf(salt, ikm, info('Content-Encoding: aes128gcm'), 16);
  const nonce = hkdf(salt, ikm, info('Content-Encoding: nonce'), 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  // 0x02 closes the only, and so last, record.
  const sealed = Buffer.concat([cipher.update(Buffer.concat([message, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, size, Buffer.from([senderPublic.length]), senderPublic, sealed]);
}

/** RFC 8292: the `Authorization` value for a push service at `audience` (an origin), good for 12 hours from `now`. */
export function vapidHeader(privateKey: string, audience: string, subject: string, now: Date): string {
  const d = Buffer.from(privateKey, 'base64url');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(d);
  const point = ecdh.getPublicKey();
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(point.subarray(1, 33)), y: b64u(point.subarray(33)) } });
  const part = (o: object) => b64u(Buffer.from(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: audience, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: subject })}`;
  // ES256 signatures are the raw r and s (RFC 7518 §3.4), which is Node's ieee-p1363 encoding, not DER.
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(signature)}, k=${b64u(point)}`;
}

/** Whether a subscription's `p256dh` is a point on P-256 (the shape alone is not enough: ECDH refuses a point off the curve). */
export function isPushKey(p256dh: string): boolean {
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    ecdh.computeSecret(Buffer.from(p256dh, 'base64url'));
    return true;
  } catch {
    return false;
  }
}
