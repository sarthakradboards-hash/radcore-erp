// RAD-207: Light unless the person chose otherwise, and the inline script agrees with readTheme.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, readTheme, THEME_KEY, THEME_SCRIPT } from './theme.ts';

const store = new Map<string, string>();
const html = { dataset: {} as Record<string, string> };
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
vi.stubGlobal('document', { documentElement: html });
afterEach(() => { store.clear(); html.dataset = {}; });

/** What the inline script leaves on <html>. */
const scripted = () => { html.dataset = {}; new Function(THEME_SCRIPT)(); return html.dataset['theme']; };

describe('theme', () => {
  it('is Light when nothing is stored or what is stored is not a theme', () => {
    expect([readTheme(), scripted()]).toEqual(['light', 'light']);
    store.set(THEME_KEY, 'purple');
    expect([readTheme(), scripted()]).toEqual(['light', 'light']);
  });

  it('keeps a choice, and the script shows it before the page paints', () => {
    for (const t of ['dark', 'system', 'light'] as const) {
      applyTheme(t);
      expect([store.get(THEME_KEY), html.dataset['theme'], readTheme(), scripted()]).toEqual([t, t, t, t]);
    }
  });
});
