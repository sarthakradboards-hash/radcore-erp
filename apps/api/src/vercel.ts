// RAD-175 (ADR-004 §7): the api as a Vercel function, on the test copy only (vercel.json's `api` service). It is built
// once per instance by startFunction, which refuses anything but APP_ENV=review over a database with the sample-data
// marker. Vercel hands the service the path as asked, /api/…, so the prefix comes off here, as Caddy's route and Next's
// development rewrite take it off elsewhere.
import express from 'express';
import { startFunction, startOnDemand } from '@radcore/lib-platform/runtime';
import { apiApp } from './serve.ts';

const ready = startOnDemand(() => startFunction('api', process.env, async ({ config, pool, log }) => {
  const { app } = await apiApp(config, pool, log);
  // Vercel's edge sets X-Forwarded-For to the client's address, one hop in front of the function: TRUST_PROXY's fixed
  // addresses (Caddy's and web's) don't exist here.
  app.set('trust proxy', 1);
  return app;
}));
// Started while the instance loads. startFunction logs a failed start; that request answers 500 through Express, and
// the next one tries the start again.
ready().catch(() => undefined);

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  const rest = req.url.replace(/^\/api(?=[/?]|$)/, '');
  req.url = rest.startsWith('/') ? rest : `/${rest}`;
  ready().then((api) => api(req, res, next), next);
});

export default app;
