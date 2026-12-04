// Web Push (RAD-182): RFC 8291 §5 and Appendix A's own example, and RFC 8292's JWT form.
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encryptPush, vapidHeader, vapidPublicKey } from './push.ts';

const b = (s: string) => Buffer.from(s, 'base64url');
// RFC 8291 §5: the receiver's keys and auth secret, the sender's one-time key, the salt and the message.
const UA_PRIVATE = 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94';
const UA_PUBLIC = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const RFC_SHARED = 'BTBZMqHH6r4Tts7J_aSIgg';
const AS_PRIVATE = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
const AS_PUBLIC = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
const SALT = 'DGv6ra1nlYgDCS1FRnbzlw';
const PLAINTEXT = 'When I grow up, I want to be a watermelon';

/** The receiver's side, as RFC 8291 §3.4 reads it, so a body we make is read back from its own bytes. */
function decrypt(body: Buffer, privateKey: string, publicKey: string, auth: string): string {
  const salt = body.subarray(0, 16);
  const senderPublic = body.subarray(21, 21 + (body[20] ?? 0));
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(b(privateKey));
  const text = (t: string) => Buffer.concat([Buffer.from(t), Buffer.from([0])]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(senderPublic), b(auth),
    Buffer.concat([text('WebPush: info'), b(publicKey), senderPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, text('Content-Encoding: aes128gcm'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, text('Content-Encoding: nonce'), 12));
  const sealed = body.subarray(21 + senderPublic.length);
  const gcm = createDecipheriv('aes-128-gcm', cek, nonce);
  gcm.setAuthTag(sealed.subarray(-16));
  const padded = Buffer.concat([gcm.update(sealed.subarray(0, -16)), gcm.final()]);
  expect(padded.at(-1)).toBe(2);
  return padded.subarray(0, -1).toString();
}

describe('encryptPush', () => {
  it('makes the RFC 8291 example message, byte for byte where the RFC prints it', () => {
    const body = encryptPush(Buffer.from(PLAINTEXT), UA_PUBLIC, RFC_SHARED, { senderPrivate: b(AS_PRIVATE), salt: b(SALT) });
    // The header: salt, record size 4096, key length 65, the sender's public key.
    expect(body.subarray(0, 16).toString('base64url')).toBe(SALT);
    expect([...body.subarray(16, 21)]).toEqual([0, 0, 16, 0, 65]);
    expect(body.subarray(21, 86).toString('base64url')).toBe(AS_PUBLIC);
    // The sealed record, as Appendix A prints its start.
    expect(body.subarray(86).toString('base64url').startsWith('8pfeW0KbunFT06SuDKoJH9Ql87S1QUrd')).toBe(true);
    expect(body).toHaveLength(86 + PLAINTEXT.length + 1 + 16);
    expect(decrypt(body, UA_PRIVATE, UA_PUBLIC, RFC_SHARED)).toBe(PLAINTEXT);
  });

  it('agrees with RFC 8291 on the shared secret the whole key schedule starts from', () => {
    const sender = createECDH('prime256v1');
    sender.setPrivateKey(b(AS_PRIVATE));
    expect(sender.computeSecret(b(UA_PUBLIC)).toString('base64url')).toBe('kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs');
  });

  it('is read back by the receiver with fresh random keys, and refuses what does not fit one record or a bad key', () => {
    const receiver = createECDH('prime256v1');
    receiver.generateKeys();
    const pub = receiver.getPublicKey().toString('base64url');
    const auth = randomBytes(16).toString('base64url');
    const body = encryptPush(Buffer.from('New job S1043'), pub, auth);
    expect(decrypt(body, receiver.getPrivateKey().toString('base64url'), pub, auth)).toBe('New job S1043');
    expect(() => encryptPush(Buffer.alloc(4080), pub, auth)).toThrow(RangeError);
    expect(() => encryptPush(Buffer.from('x'), 'AAAA', auth)).toThrow(RangeError);
  });
});

describe('vapidHeader', () => {
  it('is RFC 8292\'s JWT: its header and claims as the RFC prints them, signed ES256 as raw r and s', () => {
    const key = createECDH('prime256v1');
    key.generateKeys();
    const priv = key.getPrivateKey().toString('base64url');
    // exp 1453523768 is 12 hours after this moment.
    const header = vapidHeader(priv, 'https://push.example.net', 'mailto:push@example.com', new Date((1_453_523_768 - 12 * 3600) * 1000));
    const [, token, k] = /^vapid t=(.+), k=(.+)$/.exec(header) ?? [];
    expect(k).toBe(vapidPublicKey(priv));
    const [h, c, s] = (token ?? '').split('.');
    expect(h).toBe('eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9');
    expect(JSON.parse(Buffer.from(c ?? '', 'base64url').toString())).toEqual({ aud: 'https://push.example.net', exp: 1_453_523_768,
      sub: 'mailto:push@example.com' });
    const point = b(k ?? '');
    const pub = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33).toString('base64url') } });
    expect(b(s ?? '')).toHaveLength(64);
    expect(verify('sha256', Buffer.from(`${h}.${c}`), { key: pub, dsaEncoding: 'ieee-p1363' }, b(s ?? ''))).toBe(true);
  });

  it('derives a 65-byte uncompressed public key from the private key alone', () => {
    expect(b(vapidPublicKey(randomBytes(32).toString('base64url')))).toHaveLength(65);
  });
});
