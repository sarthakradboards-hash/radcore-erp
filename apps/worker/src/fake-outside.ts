// The recording transport for e2e and local runs (ADR-013 §9, RC-143): with RADCORE_FAKE_OUTSIDE=1 the worker's outbound clients
// reach no network. Each call is appended, as a line of JSON, to the file named by RADCORE_FAKE_OUTSIDE_LOG, which the spec reads;
// the answers are the shapes the providers publish, made up. It starts only where APP_ENV is ci or development, and nothing else sets it.
import { appendFileSync } from 'node:fs';
import { type Transport } from '@radcore/lib-platform';

export function fakeOutside(env: NodeJS.ProcessEnv): Transport | undefined {
  if (env['RADCORE_FAKE_OUTSIDE'] !== '1') return undefined;
  if (env['APP_ENV'] !== 'ci' && env['APP_ENV'] !== 'development') throw new Error('RADCORE_FAKE_OUTSIDE is for tests and runs only where APP_ENV is ci or development');
  const log = env['RADCORE_FAKE_OUTSIDE_LOG'];
  if (log === undefined || log === '') throw new Error('RADCORE_FAKE_OUTSIDE needs RADCORE_FAKE_OUTSIDE_LOG, the file the calls are written to');
  return {
    // A public address, so the client's own checks pass as they do for the real host.
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    send: async (url, _to, init) => {
      appendFileSync(log, `${JSON.stringify({ method: init.method, url: url.href, headers: Object.keys(init.headers), body: init.body === undefined ? null : String(init.body) })}\n`);
      const json = (status: number, body: unknown) => ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(body)) });
      // The variant's own number doubles as its inventory item, so a run can tell its items apart.
      const variant = /\/variants\/(\d+)\.json$/.exec(url.pathname)?.[1];
      if (variant !== undefined) return json(200, { variant: { id: Number(variant), inventory_item_id: Number(variant) } });
      if (url.pathname.endsWith('/inventory_levels/set.json')) return json(200, { inventory_level: { available: 0 } });
      return json(404, { errors: 'Not Found' });
    },
  };
}
