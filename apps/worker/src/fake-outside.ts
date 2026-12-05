// The recording transport for e2e and local runs (ADR-013 §9, RC-143): with RADCORE_FAKE_OUTSIDE=1 the worker's outbound clients
// reach no network. Each call is appended, as a line of JSON, to the file named by RADCORE_FAKE_OUTSIDE_LOG, which the spec reads;
// the answers are the shapes the providers publish, made up. loadConfig refuses it in production, and nothing else sets it.
import { appendFileSync } from 'node:fs';
import { type Transport } from '@radcore/lib-platform';

/** `enabled` is the config's `fakeOutside`, which loadConfig refuses in production. */
export function fakeOutside(enabled: boolean, env: NodeJS.ProcessEnv): Transport | undefined {
  if (!enabled) return undefined;
  const log = env['RADCORE_FAKE_OUTSIDE_LOG'];
  if (log === undefined || log === '') throw new Error('RADCORE_FAKE_OUTSIDE needs RADCORE_FAKE_OUTSIDE_LOG, the file the calls are written to');
  return {
    // A public address, so the client's own checks pass as they do for the real host.
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    send: async (url, _to, init) => {
      appendFileSync(log, `${JSON.stringify({ method: init.method, url: url.href, headers: Object.keys(init.headers), body: init.body === undefined ? null : String(init.body) })}\n`);
      const json = (status: number, body: unknown) => ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(body)) });
      // WhatsApp's send: the template's name picks the answer, so a run chooses what happens to its message.
      if (url.hostname === 'graph.facebook.com' && url.pathname.endsWith('/messages')) {
        const name = (JSON.parse(String(init.body ?? '{}')) as { template?: { name?: string } }).template?.name ?? '';
        if (name.includes('_timeout')) throw new Error('timed out');
        if (name.includes('_reject')) return json(400, { error: { message: 'Template rejected', code: 132001 } });
        return json(200, { messages: [{ id: `wamid.E2E${String(Date.now())}${String(Math.floor(Math.random() * 1e6))}` }] });
      }
      // The variant's own number doubles as its inventory item, so a run can tell its items apart.
      const variant = /\/variants\/(\d+)\.json$/.exec(url.pathname)?.[1];
      if (variant !== undefined) return json(200, { variant: { id: Number(variant), inventory_item_id: Number(variant) } });
      if (url.pathname.endsWith('/inventory_levels/set.json')) return json(200, { inventory_level: { available: 0 } });
      return json(404, { errors: 'Not Found' });
    },
  };
}
