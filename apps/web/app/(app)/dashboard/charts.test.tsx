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

it('leaves names out on a phone only where they would not fit, and none of a narrow chart', () => {
  const shown = (names: string[], narrow = false) => {
    const html = renderToStaticMarkup(<Bars narrow={narrow} caption="c" categoryHead="Month" categories={names} series={[{ name: 'Paid', tone: 1, values: [] }]} />);
    return [...html.matchAll(/<text (?![^>]*data-crowded)[^>]*>([^<]*)</g)].map((m) => m[1]);
  };
  const six = ['Jan 33', 'Feb 33', 'Mar 33', 'Apr 33', 'May 33', 'Jun 33'];
  expect(shown(six)).toEqual(six);
  expect(shown([...six, 'Jul 33', 'Aug 33', 'Sep 33', 'Oct 33', 'Nov 33', 'Dec 33'])).toEqual(['Feb 33', 'Apr 33', 'Jun 33', 'Aug 33', 'Oct 33']);
  // Dates are wide: the first and last of thirteen would stand past the drawing, so the names shown start further in.
  const weeks = Array.from({ length: 13 }, (_, i) => `${String(i + 1).padStart(2, '0')}-11-2026`);
  expect(shown(weeks)).toEqual(['03-11-2026', '07-11-2026', '11-11-2026']);
  expect(shown(['CGST', 'SGST', 'IGST', 'CESS'], true)).toHaveLength(4);
});

it('writes dates short on the axis, three or more on a phone, and in full in the table', () => {
  const weeks = ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25'];
  const html = renderToStaticMarkup(<Bars dates caption="c" categoryHead="Week" categories={weeks} series={[{ name: 'Received', tone: 1, values: [] }]} />);
  expect([...html.matchAll(/<text (?![^>]*data-crowded)[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual(['14 Dec', '28 Dec', '11 Jan 27']);
  expect(html).toContain('>7 Dec</text>');
  expect(html).toContain('<title>07-12-2026</title>');
  expect(html).toContain('>07-12-2026</th>');
});
