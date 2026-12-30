import { expect, it } from 'vitest';
import { ModuleIcon } from './module-icons.tsx';
import { NAV } from './nav.ts';

it('draws an icon for every app on Home', () => {
  const plain = NAV.filter((item) => item.label !== 'nav.home' && ModuleIcon({ label: item.label }) === null);
  expect(plain.map((item) => item.label)).toEqual([]);
});
