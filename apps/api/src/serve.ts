// The api's app with everything its routes need, built from the checked settings and the pool: shared by the
// long-running server (main.ts) and the test copy's Vercel function (vercel.ts, RAD-175).
import { createEnquiryForm } from '@radcore/lib-crm';
import { TURNSTILE_ORIGIN, turnstileSecretFor } from '@radcore/lib-integrations';
import { createClientErrors, createOutbound, createSecrets, sessionCookieFor, type Config } from '@radcore/lib-platform';
import { authenticateSession, createAlerter, createAuth, createDatabase, newPasswordCheckFor, startFileStore, type Logger, type Pool,
  type Stoppable } from '@radcore/lib-platform/runtime';
import { createApp } from './app.ts';
import { apiRoutes } from './routes.ts';
import webhooks from './routes/hooks.ts';

/** The app, and what to stop after the server, which stops first so no request is left signing with stopped credentials. */
export async function apiApp(config: Config, pool: Pool, log: Logger): Promise<{ app: ReturnType<typeof createApp>; stops: Stoppable[] }> {
  const db = createDatabase(pool);
  const files = await startFileStore(config.s3, log);
  const auth = await createAuth(config, log);
  const session = sessionCookieFor(config.publicOrigin);
  const alert = createAlerter(config.alertWebhookUrl, log, { repeats: auth.limits });
  // Sign-in and the password routes are built at start, with Argon2id and the lockout store (createAuth).
  // Turnstile's siteverify, through the outbound client (L8): the enquiry form's check (RAD-107). TURNSTILE_SECRET, or
  // a published test secret where turnstileSecretFor allows one.
  const turnstile = { outbound: createOutbound({ name: 'turnstile', allowedOrigins: [TURNSTILE_ORIGIN] }, { log }),
    secret: turnstileSecretFor(config.appEnv, config.turnstile.secret) };
  const api = { db, routes: apiRoutes(auth, createClientErrors(log, alert), createEnquiryForm(turnstile)), webhooks,
    newPasswordCheck: newPasswordCheckFor(config, log), files: files.store,
    secrets: createSecrets(config.secrets), guards: auth.guards,
    alert,
    // GET /me isn't activity: the shell reads it every minute, and that mustn't keep an idle session alive (RAD-52).
    authenticate: (req: { get(name: string): string | undefined }, route: string) =>
      authenticateSession(db, session.tokenIn(req.get('cookie')), { touch: route !== 'GET /me' }) };
  return { app: createApp(config, log, api), stops: [files, auth.store] };
}
