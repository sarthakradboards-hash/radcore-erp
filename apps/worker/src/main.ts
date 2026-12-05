// The worker (ADR-001 §8, RAD-44): every job on pg-boss, dead-letter alerts, the heartbeat (ADR-004 §2) and the outbox
// relay (ADR-002 §4). pg-boss's schema comes from the migrations (RAD-25): run `npm run db:migrate` first.
import {
  createAlerter, createDatabase, createJobQueue, loadPrincipal, mailerFor, runJobs, startFileStore, startHeartbeat,
  startProcess,
} from '@radcore/lib-platform/runtime';
import { GRAPH_ORIGIN, WHATSAPP_ORIGIN, fakeGraph } from '@radcore/lib-integrations';
import { createOutbound, createSecrets, PUSH_ORIGINS } from '@radcore/lib-platform';
import { SHOPIFY_SHOP_DOMAIN } from '@radcore/lib-sales';
import { fakeOutside } from './fake-outside.ts';
import { workerJobs } from './worker-jobs.ts';

await startProcess('worker', async ({ config, pool, log }) => {
  const fake = fakeOutside(config.fakeOutside, process.env);
  const alert = createAlerter(config.alertWebhookUrl, log);
  const queue = createJobQueue(config.database, log);
  const files = await startFileStore(config.s3, log);
  const secrets = createSecrets(config.secrets);
  const withMail = workerJobs({ mailer: mailerFor(config, log), publicOrigin: config.publicOrigin }, {
    secrets, publicOrigin: config.publicOrigin,
    outbound: (credential) => createOutbound({ name: 'push', allowedOrigins: PUSH_ORIGINS, credential, logPath: false }, { log }),
  }, { secrets, outbound: (credential) => createOutbound({ name: 'whatsapp', allowedOrigins: [WHATSAPP_ORIGIN], credential }, { log, ...(fake === undefined ? {} : { transport: fake }) }) }, {
    // The store's address is a setting, read in the job's transaction; its calls reach only that origin (ADR-013 §7).
    origin: (ctx) => { const d = ctx.settings.get(SHOPIFY_SHOP_DOMAIN); return d === '' ? null : `https://${d}`; },
    outbound: (origin, credential) => createOutbound({ name: 'shopify', allowedOrigins: [origin], credential }, { log, ...(fake === undefined ? {} : { transport: fake }) }),
  }, {
    // RADCORE_FAKE_OUTSIDE=1 (e2e): Meta is answered by the fake Graph server (ADR-013 §9).
    secrets, outbound: (credential) => createOutbound({ name: 'meta', allowedOrigins: [GRAPH_ORIGIN], credential },
      config.fakeOutside ? { log, transport: fakeGraph() } : { log }),
  });
  // A job queued by a person runs as them as they are now: their keys are read when it runs (RAD-35).
  const db = createDatabase(pool);
  const running = await runJobs(queue, withMail, log, { db, alert, relay: true, files: files.store, loadPrincipal: loadPrincipal(db) });
  return [startHeartbeat(config.heartbeatUrl, log), running, files];
});
