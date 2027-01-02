// Browser journeys (RAD-15, ADR-003 §2): Playwright starts the API, the worker and a production build of the web app
// from this checkout, on fixed ports, against the e2e database. Run with `npm run e2e`; see e2e/README.md.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// Fixed ports. The override is for running beside another checkout's suite on one machine; CI uses the defaults.
const WEB_PORT = Number(process.env['E2E_WEB_PORT'] ?? 3100);
const API_PORT = Number(process.env['E2E_API_PORT'] ?? 3101);
const CI = Boolean(process.env['CI']);
// The files bucket's origin: SeaweedFS's, as dev uses (tools/dev-env.ts). In e2e a stand-in listens there
// (fake-bucket.ts, RAD-171), or the dev SeaweedFS if it is already up; files-csp.spec.ts answers for it by route.
const S3_PORT = Number(process.env['E2E_S3_PORT'] ?? 8333);
const FILES_ORIGIN = `http://127.0.0.1:${S3_PORT}`;
// Flow 9 marks a month filed, which a database allows once, so CI runs it in Chromium only. To run it in another
// engine on a freshly migrated database: E2E_MONTH_ONLY=1 npm run e2e -- flow-09 --project=firefox
const MONTH_ONLY = Boolean(process.env['E2E_MONTH_ONLY']);
// The e2e database, never the dev one: tests will write to it once there are tables (M1).
const DATABASE_URL = process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e';
// The api and worker refuse to start without ADR-004 §5's settings (RAD-28). `npm run e2e` writes them to the root
// .env first (`npm run dev:env`), and both load it; these win over it. APP_ENV ci: the e2e database uses trust auth,
// so its URL has no password, which only CI may use.
// PUBLIC_ORIGIN is the e2e web app's, not dev's, so the origin check (M1-21) accepts e2e's writes.
// RADCORE_FAKE_OUTSIDE: Cloudflare and Meta are answered by the fakes, never the network (ADR-013 §9).
const serverEnv = { DATABASE_URL, API_PORT: String(API_PORT), APP_ENV: 'ci', PUBLIC_ORIGIN: `http://127.0.0.1:${WEB_PORT}`,
  S3_ENDPOINT: FILES_ORIGIN, RADCORE_FAKE_OUTSIDE: '1' };

// The specs Firefox and WebKit run besides Chromium, one a line so two changes don't clash.
const FIREFOX = [
  'download',
  'filter-dates',
  'form-focus-picker',
  'form-narrowing',
  'half-date',
  'jobs-cards',
  'hr-employees',
  'invoice-new',
  'kit',
  'leave-guard',
  'new-row-focus',
  'list-tools',
  'phone-tables',
  'page-frame',
  'new-document',
  'table-fit',
];
const WEBKIT = [
  'auth-[a-z-]+',
  'download',
  'filter-dates',
  'form-focus-picker',
  'form-narrowing',
  'half-date',
  'jobs-cards',
  'kit',
  'leave-guard',
  'new-row-focus',
  'list-tools',
  'phone-tables',
  'table-dates',
  'new-document',
  'table-fit',
];
// Final sweep only (never merged): its jobs run these in every engine; the journeys job, with no SWEEP, runs as dev does.
const SWEEP = process.env['SWEEP'] ? ['sweep', 'sweep-more', 'o[0-9]+', 'reinspect', 'walk-in-shared-phone', 'new-document-live', 'import-shipments', 'unit-swap', 'party-history', 'quick-bill'] : [];
const inEngine = (specs: string[]) => MONTH_ONLY ? /flow-09-.*\.spec\.ts$/ : new RegExp(`(${[...specs, ...SWEEP].join('|')})\\.spec\\.ts$`);

export default defineConfig({
  testDir: '.',
  outputDir: 'test-results',
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: CI ? [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]] : 'list',
  // One person per built-in role, seeded and signed in for real once the servers are up (RAD-58, e2e/people.ts). It
  // writes to the e2e database as its superuser: E2E_SEED_DATABASE_URL, default postgres://radcore@127.0.0.1:5432.
  globalSetup: './global-setup.ts',
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  // Every spec runs in Chromium. The UI kit runs in Firefox and WebKit too (RAD-75): its widgets are where engines
  // differ. The auth journeys run in WebKit too (RAD-58): session cookies are where it has differed. Not in Firefox,
  // so a run stays under the api's 100-a-minute sign-in limit, which every test shares from one address. The harness
  // self-checks stay Chromium-only; some check Chromium's own error texts.
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testMatch: inEngine(FIREFOX) },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testMatch: inEngine(WEBKIT) },
  ],
  // Never reuse a server already on a port: it may be another checkout's code. A busy port fails the run instead.
  webServer: [
    {
      name: 'files',
      command: 'node fake-bucket.ts',
      env: { E2E_S3_PORT: String(S3_PORT) },
      port: S3_PORT,
      // The one server that may already be up: a developer's own SeaweedFS (compose.dev.yml) is the real thing.
      reuseExistingServer: !CI,
    },
    {
      name: 'api',
      command: 'node --env-file=.env apps/api/src/main.ts',
      cwd: '..',
      env: serverEnv,
      url: `http://127.0.0.1:${API_PORT}/health`,
    },
    {
      name: 'worker',
      // It runs pg-boss, so the e2e database needs the migrations first (CI's db:migrate step; e2e/README.md).
      command: 'node --env-file=.env apps/worker/src/main.ts',
      cwd: '..',
      // The outside world is faked (ADR-013 §9): the worker's calls to Shopify are written to a file the spec reads.
      env: { ...serverEnv, RADCORE_FAKE_OUTSIDE: '1', RADCORE_FAKE_OUTSIDE_LOG: join(tmpdir(), `radcore-fake-outside-${String(API_PORT)}.log`) },
      // No url to poll, so wait for the line startProcess logs only after the queue starts; a failed start fails the run.
      wait: { stdout: /worker: started/ },
    },
    {
      name: 'web',
      // A production build, as people will use it: no dev overlay or hot reload in the page.
      command: `npx next build && npx next start --hostname 127.0.0.1 --port ${WEB_PORT}`,
      cwd: '../apps/web',
      // The dev/ci /api rewrite (RAD-50, apps/web/next.config.ts) is fixed at `next build`, so the build needs these:
      // the browser's /api calls then reach the e2e API, as Caddy routes them when deployed (RAD-74).
      // KIT_PAGE turns on /kit, the UI kit gallery kit.spec.ts drives (RAD-75); kit-guard allows it only in dev and CI.
      // S3_FILES_ORIGIN: the one origin the CSP lets the page upload to (RAD-43); files-csp.spec.ts stubs it.
      env: { APP_ENV: 'ci', API_INTERNAL_URL: `http://127.0.0.1:${API_PORT}`, KIT_PAGE: '1', S3_FILES_ORIGIN: FILES_ORIGIN },
      url: `http://127.0.0.1:${WEB_PORT}`,
      timeout: 180_000,
    },
  ],
});
