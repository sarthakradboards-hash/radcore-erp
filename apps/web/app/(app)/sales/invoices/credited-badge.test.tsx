import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CreditedBadge } from './credited-badge.tsx';

it('says Credited, Part credited or nothing by what the notes credited (D-038)', () => {
  const said = (credited: string) => renderToStaticMarkup(<CreditedBadge total="1050.00" credited={credited} />).replace(/<[^>]+>/g, '');
  expect([said('1050.00'), said('525.00'), said('0.00')]).toEqual(['Credited', 'Part credited', '']);
});
