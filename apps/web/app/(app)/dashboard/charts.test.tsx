// The charts' lengths come from the server's figures; each has the same figures as a table (RAD-176).
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Bars, Donut } from './charts.tsx';

const heights = (html: string) => [...html.matchAll(/<rect [^>]*height="([\d.]+)"/g)].map((m) => Number(m[1]));

it('draws bars in proportion from the axis, and tables every figure', () => {
  const html = renderToStaticMarkup(<Bars caption="c" categoryHead="Month" categories={['Jan', 'Feb']}
    series={[{ name: 'Income', tone: 1, values: ['1000.00', '250.50'] }]} />);
  const [a, b] = heights(html);
  expect(b! / a!).toBeCloseTo(0.2505, 4);
  expect(html).toContain('₹1,000.00');
  expect(html).toContain('₹250.50');
});

it('draws a loss below the axis', () => {
  const html = renderToStaticMarkup(<Bars caption="c" categoryHead="Month" categories={['Jan', 'Feb']}
    series={[{ name: 'Profit', tone: 1, values: ['300.00', '-100.00'] }]} />);
  const [up, down] = heights(html);
  expect(down! / up!).toBeCloseTo(1 / 3, 4);
});

it('gives each donut slice its share, worded in the table', () => {
  const html = renderToStaticMarkup(<Donut caption="c" nameHead="Place" valueHead="Value" shareHead="Share" centre="₹4.00"
    slices={[{ name: 'Store', value: '3.00', tone: 1 }, { name: 'Bay', value: '1.00', tone: 2 }]} />);
  expect(html).toContain('<td>75.0%</td>');
  expect(html).toContain('<td>25.0%</td>');
});

it('marks a chart of few names to draw them larger on a phone, and no other', () => {
  const draw = (names: number, narrow = false) => renderToStaticMarkup(<Bars narrow={narrow} caption="c" categoryHead="Month"
    categories={Array.from({ length: names }, (_, i) => `M${i}`)} series={[{ name: 'Paid', tone: 1, values: [] }]} />);
  expect([draw(6), draw(7), draw(4, true)].map((html) => html.includes('dash-few'))).toEqual([true, false, false]);
});
