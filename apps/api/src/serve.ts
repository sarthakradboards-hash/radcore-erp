// The api's app with everything its routes need: shared by main.ts and the test copy's vercel.ts (RAD-175).
import { createEnquiryForm } from '@radcore/lib-crm';
import { createCounterForm } from '@radcore/lib-service';
import { TURNSTILE_ORIGIN, turnstilePasses, turnstileSecretFor } from '@radcore/lib-integrations';
import { createClientErrors, createOutbound, createSecrets, recordingTransport, sessionCookieFor, setMailAccount, type Config } from '@radcore/lib-platform';
import { authenticateSession, createAlerter, createAuth, createDatabase, newPasswordCheckFor, startFileStore, type Logger, type Pool,
  type Stoppable } from '@radcore/lib-platform/runtime';
import { createApp } from './app.ts';
import { apiRoutes } from './routes.ts';
import webhooks from './routes/hooks.ts';

/** The app, and what to stop after the server, which stops first so no request is left signing with stopped credentials. */
export async function apiApp(config: Config, pool: Pool, log: Logger): Promise<{ app: ReturnType<typeof createApp>; stops: Stoppable[] }> {
  setMailAccount(config.mailFrom !== null);
  const db = createDatabase(pool);
  const files = await startFileStore(config.s3, log);
  const auth = await createAuth(config, log);
  const session = sessionCookieFor(config.publicOrigin);
  const alert = createAlerter(config.alertWebhookUrl, log, { repeats: auth.limits });
  // The enquiry form's Turnstile check (RAD-107), through the outbound client (L8).
  // RADCORE_FAKE_OUTSIDE=1 (e2e): Cloudflare is answered by the recording fake (ADR-013 §9).
  const { transport } = recordingTransport({ [`POST ${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`]: { status: 200, body: '{"success":true}' } });
  const turnstile = { outbound: createOutbound({ name: 'turnstile', allowedOrigins: [TURNSTILE_ORIGIN] },
    config.fakeOutside ? { log, transport } : { log }),
    secret: turnstileSecretFor(config.appEnv, config.turnstile.secret) };
  const api = { db, routes: apiRoutes(auth, createClientErrors(log, alert), createEnquiryForm(turnstile),
    createCounterForm((token) => turnstilePasses(turnstile.outbound, turnstile.secret, token))), webhooks,
    newPasswordCheck: newPasswordCheckFor(config, log), files: files.store, secrets: createSecrets(config.secrets),
    guards: auth.guards, alert,
    // GET /me isn't activity: the shell reads it every minute, and that mustn't keep an idle session alive (RAD-52).
    authenticate: (req: { get(name: string): string | undefined }, route: string) =>
      authenticateSession(db, session.tokenIn(req.get('cookie')), { touch: route !== 'GET /me' }) };
  return { app: createApp(config, log, api), stops: [files, auth.store] };
}
