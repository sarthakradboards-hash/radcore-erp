// RAD-175 (ADR-004 §7): the api as a Vercel function, on the test copy only; startFunction refuses anything but
// APP_ENV=review over sample data. Vercel passes /api/… as asked, so the prefix comes off here, as Caddy does elsewhere.
import express from 'express';
import { startFunction, startOnDemand } from '@radcore/lib-platform/runtime';
import { apiApp } from './serve.ts';

const ready = startOnDemand(() => startFunction('api', process.env, async ({ config, pool, log }) => {
  const { app } = await apiApp(config, pool, log);
  // Vercel's edge, one hop in front, sets X-Forwarded-For; TRUST_PROXY's addresses don't exist here.
  app.set('trust proxy', 1);
  return app;
}));
// Started while the instance loads; a failed start is logged, its request answers 500, and the next one retries.
ready().catch(() => undefined);

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  const rest = req.url.replace(/^\/api(?=[/?]|$)/, '');
  req.url = rest.startsWith('/') ? rest : `/${rest}`;
  ready().then((api) => api(req, res, next), next);
});

export default app;
