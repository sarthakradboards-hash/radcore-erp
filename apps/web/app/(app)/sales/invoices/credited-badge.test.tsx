import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CreditedBadge } from './credited-badge.tsx';

it('says Credited, Part credited or nothing by what is left, not by the rounded totals (D-038)', () => {
  const said = (credited: string, full: boolean) => renderToStaticMarkup(<CreditedBadge credited={credited} full={full} />).replace(/<[^>]+>/g, '');
  expect([said('1221.00', true), said('525.00', false), said('0.00', false)]).toEqual(['Credited', 'Part credited', '']);
});
