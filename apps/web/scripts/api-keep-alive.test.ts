// RAD-252: a save or a read through the web server never meets a connection the API is closing. Next's rewrite proxy
// keeps its connections to the API with no idle time of its own (so Node ignores the API's Keep-Alive hint), and the
// API must not close them first: here it's busy past Node's default 5 s and 1 s of grace, so its idle timer is due
// when the next request is already on the wire.
// The API's real listen() runs in its own process, and requests go through the function Next's rewrites call.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { proxyRequest } from 'next/dist/server/lib/router-utils/proxy-request';
import { afterAll, beforeAll, expect, it } from 'vitest';

const api = spawn(process.execPath, ['--input-type=module', '-e', `
    import express from 'express';
    import { listen } from './apps/api/src/app.ts';
    import { writeSync } from 'node:fs';
    process.stdin.on('data', () => { writeSync(1, 'busy'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 7_000); });
    const app = express().post('/save', (req, res) => { res.send('saved'); });
    console.log((await listen(app, 0, '127.0.0.1')).port);`],
  { cwd: fileURLToPath(new URL('../../..', import.meta.url)), stdio: ['pipe', 'pipe', 'inherit'] });
const started = once(api.stdout, 'data') as Promise<[Buffer]>;
// Starting the API's process can take half a minute on a busy machine, so it has its own limit.
beforeAll(async () => { await started; }, 120_000);
afterAll(() => { api.kill(); });

it('answers a save that arrives as the API would have closed the idle connection', { timeout: 30_000 }, async () => {
  const port = String((await started)[0]).trim();
  const web = createServer((req, res) => {
    proxyRequest(req, res, new URL(`http://127.0.0.1:${port}/save`) as never).catch(() => undefined);
  }).listen(0, '127.0.0.1');
  await once(web, 'listening');
  const address = web.address() as { port: number };
  const save = async () => (await fetch(`http://127.0.0.1:${address.port}/`, { method: 'POST' })).status;
  try {
    expect(await save()).toBe(200);
    api.stdin.write('go');
    await once(api.stdout, 'data');
    expect(await save()).toBe(200);
  } finally {
    web.closeAllConnections();
    web.close();
  }
});
