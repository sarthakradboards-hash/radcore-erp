// A fake Meta Graph API for e2e (RAD-200, ADR-013 §9), chosen only by RADCORE_FAKE_OUTSIDE=1. It answers from the request
// alone, so the api, the worker and a spec need share nothing:
// - GET /{lead}: a lead whose phone and name come from its id;
// - GET /{form}/leads: two leads of the form, `{form}1` and `{form}2`;
// - POST /debug_token: the page token's check; a token ending `-<n>d` ends in n days, one ending `-bad` is refused.
import type { Transport } from '@radcore/lib-platform';
import { GRAPH_ORIGIN, GRAPH_VERSION } from './meta.ts';

const lead = (id: string) => ({ id, created_time: '2026-12-05T10:00:00+0000', field_data: [
  { name: 'full_name', values: [`Graph Lead ${id}`] },
  { name: 'phone_number', values: [`+9198${id.padStart(8, '0').slice(-8)}`] },
  { name: 'email', values: [`lead${id}@example.test`] }] });

export function fakeGraph(now: () => Date = () => new Date()): Transport {
  const answer = (status: number, body: unknown) => ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(body)) });
  return {
    resolve: async () => [{ address: '157.240.1.1', family: 4 }],
    send: async (url, _to, init) => {
      const token = /^Bearer (.+)$/.exec(init.headers['authorization'] ?? init.headers['Authorization'] ?? '')?.[1];
      if (url.origin !== GRAPH_ORIGIN || token === undefined || token.endsWith('-bad')) return answer(401, { error: { code: 190, message: 'Invalid token' } });
      const path = url.pathname.slice(`/${GRAPH_VERSION}`.length);
      if (init.method === 'POST' && path === '/debug_token') {
        const days = /-(\d+)d$/.exec(token)?.[1];
        return answer(200, { data: { is_valid: true, ...(days === undefined ? {} : { expires_at: Math.floor(now().getTime() / 1000) + Number(days) * 86_400 }) } });
      }
      const form = /^\/(\d+)\/leads$/.exec(path)?.[1];
      // A form whose id ends in 9 has its two leads on two pages, to show the catch-up follows the cursor.
      if (init.method === 'GET' && form !== undefined) {
        if (!form.endsWith('9')) return answer(200, { data: [lead(`${form}1`), lead(`${form}2`)] });
        return url.searchParams.get('after') === null ? answer(200, { data: [lead(`${form}1`)], paging: { cursors: { after: 'p2' }, next: 'next' } })
          : answer(200, { data: [lead(`${form}2`)], paging: { cursors: { after: 'p2' } } });
      }
      const one = /^\/(\d+)$/.exec(path)?.[1];
      if (init.method === 'GET' && one !== undefined) return answer(200, lead(one));
      return answer(404, { error: { code: 100, message: 'Unknown path' } });
    },
  };
}
