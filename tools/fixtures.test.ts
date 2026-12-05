// RAD-196 (ADR-013 §9, §10; RC-143): every provider fixture is listed in the manifest as synthetic or shape-recorded, and
// every manifest line has its file, so no unlisted payload (a real one pasted in, say) reaches the public repo unseen.
// The recording fake answers from a table, keeps what was sent, and refuses to run where real accounts are.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createOutbound, loadConfig, recordingTransport } from '@radcore/lib-platform';
import { testProductionSettings, testSettings } from '@radcore/test-helpers';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../packages/lib-integrations/fixtures/', import.meta.url);
const files = (dir = ''): string[] => readdirSync(new URL(dir, ROOT), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(join(dir, e.name)) : e.name === 'manifest.json' && dir === '' ? [] : [join(dir, e.name).replaceAll('\\', '/')]);

describe('the fixture layout', () => {
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', ROOT), 'utf8')) as Record<string, string>;
  it('lists every fixture, as <provider>/<topic>.<case>.json, synthetic or shape-recorded, and no missing file', () => {
    expect(Object.keys(manifest).toSorted()).toEqual(files().toSorted());
    for (const [name, kind] of Object.entries(manifest)) {
      expect(name).toMatch(/^[a-z]+\/[a-z0-9-]+\.[a-z0-9-]+\.json$/);
      expect(['synthetic', 'shape-recorded']).toContain(kind);
      expect(() => JSON.parse(readFileSync(new URL(name, ROOT), 'utf8'))).not.toThrow();
    }
  });
});

describe('the recording fake (RADCORE_FAKE_OUTSIDE)', () => {
  it('answers from its table, keeps what was sent, and answers an unlisted call 404', async () => {
    const { transport, sent } = recordingTransport({ 'POST https://graph.facebook.com/v1/send': { status: 200, body: '{"ok":true}' } });
    const client = createOutbound({ name: 'fake', allowedOrigins: ['https://graph.facebook.com'] },
      { log: { info: () => undefined, error: () => undefined }, transport });
    const ok = await client.request('https://graph.facebook.com/v1/send?x=1', { method: 'POST', body: 'hello' });
    expect([ok.status, ok.body.toString()]).toEqual([200, '{"ok":true}']);
    expect((await client.request('https://graph.facebook.com/v1/other')).status).toBe(404);
    expect(sent.map((s) => [s.method, s.body])).toEqual([['POST', 'hello'], ['GET', '']]);
  });

  it('is on only when asked, and refused wherever NODE_ENV is production', () => {
    expect(loadConfig(testSettings(), 'api').fakeOutside).toBe(false);
    expect(loadConfig({ ...testSettings(), RADCORE_FAKE_OUTSIDE: '1' }, 'api').fakeOutside).toBe(true);
    expect(() => loadConfig({ ...testProductionSettings(), RADCORE_FAKE_OUTSIDE: '1' }, 'api')).toThrow(/RADCORE_FAKE_OUTSIDE must not be set/);
  });
});
