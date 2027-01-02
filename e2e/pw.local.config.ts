// Laptop only, never committed: the web build takes longer than CI's 180 s here.
import base from './playwright.config.ts';
export default { ...base, webServer: (base.webServer as { name?: string }[]).map((s) => (s.name === 'web' ? { ...s, timeout: 900_000 } : s)) };
