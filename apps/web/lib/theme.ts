// The colour theme (RAD-207): Light by default, Dark, or System (follow the device). The choice is kept in localStorage and
// put on <html data-theme> before the first paint by THEME_SCRIPT, so a reload never flashes the wrong theme; globals.css
// reads the attribute.
export const THEME_KEY = 'radcore-theme';
export const THEMES = ['light', 'dark', 'system'] as const;
export type Theme = (typeof THEMES)[number];

const parse = (v: string | null): Theme => THEMES.find((x) => x === v) ?? 'light';

/** The stored choice; Light where none is stored or storage is blocked. */
export function readTheme(): Theme {
  try {
    return parse(localStorage.getItem(THEME_KEY));
  } catch {
    return 'light';
  }
}

/** Shows `theme` now and keeps it for next time. */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset['theme'] = theme;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch { /* private mode: the choice lasts this tab only */ }
}

/** The inline script in <head> (nonce'd, proxy.ts): the same reading as readTheme, with nothing to import. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem('${THEME_KEY}');document.documentElement.dataset.theme=t==='dark'||t==='system'?t:'light'}catch(e){document.documentElement.dataset.theme='light'}`;
