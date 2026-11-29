import { startProcess } from '@radcore/lib-platform/runtime';
import { listen } from './app.ts';
import { apiApp } from './serve.ts';

await startProcess('api', async ({ config, pool, log }) => {
  const { app, stops } = await apiApp(config, pool, log);
  const server = await listen(app, Number(process.env['API_PORT'] ?? 3001), '127.0.0.1');
  log.info(`api listening on http://127.0.0.1:${server.port}`);
  // The server stops first, so no request is left signing with stopped credentials.
  return [server, ...stops];
});
