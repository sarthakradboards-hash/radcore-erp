// The recording transport e2e uses instead of the network (ADR-013 §9, RC-143): chosen by RADCORE_FAKE_OUTSIDE=1, which
// loadConfig refuses when NODE_ENV is production. It answers from a table of fixtures and keeps what was sent, so a spec
// reads it. The outbound client's own checks (origins, no token in a URL) still run in front of it.
import type { Transport } from './outbound.ts';

export type FakeAnswer = { status: number; body: string };
export type Sent = { method: string; url: string; headers: Record<string, string>; body: string };

/** `answers` is keyed `<METHOD> <origin><path>` (no query); a call with no answer gets 404, so a missing fixture shows. */
export function recordingTransport(answers: Readonly<Record<string, FakeAnswer>>): { transport: Transport; sent: Sent[] } {
  const sent: Sent[] = [];
  const transport: Transport = {
    // A documentation-range address is refused as non-public by the client, so the fake names a public one.
    resolve: async () => [{ address: '157.240.1.1', family: 4 }],
    send: async (url, _to, init) => {
      sent.push({ method: init.method, url: url.href, headers: init.headers, body: init.body === undefined ? '' : String(init.body) });
      const a = answers[`${init.method} ${url.origin}${url.pathname}`] ?? { status: 404, body: '' };
      return { status: a.status, headers: { 'content-type': 'application/json' }, body: Buffer.from(a.body) };
    },
  };
  return { transport, sent };
}
