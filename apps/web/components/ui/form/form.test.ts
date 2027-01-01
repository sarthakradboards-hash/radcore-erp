import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { plainAmount, SelectField } from './fields.tsx';
import { Form, requiredNames } from './form.tsx';

// A pick made in the server's HTML went back to the default when the form took over (e2e-playwright on #549).
it('takes no pick, typing or press in the server’s HTML, which the form would write over', () => {
  const controls = [
    createElement(SelectField, { key: 'kind', name: 'kind', label: 'Kind', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }),
    createElement('button', { key: 'save', type: 'submit' }, 'Save'),
  ];
  const props = { schema: z.object({ kind: z.string() }), defaultValues: { kind: 'a' }, onSubmit: async () => {}, children: controls };
  const html = renderToString(createElement(Form, props));
  // Every control sits inside the one disabled fieldset: none before it, none after it.
  const [before, rest = ''] = html.split(/<fieldset [^>]*disabled=""[^>]*>/);
  const [inside, after] = rest.split('</fieldset>');
  expect(inside).toMatch(/<select\b[\s\S]*<button\b/);
  expect(`${before}${after}`).not.toMatch(/<(select|input|textarea|button)\b/);
});

it('stars only the fields an untouched form is refused for', () => {
  const blankToNull = z.string().transform((v) => (v === '' ? null : v));
  const schema = z.object({ name: z.string().min(1), kinds: z.array(z.string()).min(1), gstin: blankToNull, composition: z.boolean(), date: z.iso.date() });
  expect([...requiredNames(schema, { name: '', kinds: [], gstin: '', composition: false, date: '2026-12-30' })].sort()).toEqual(['date', 'kinds', 'name']);
});

it('takes the commas out of a grouped amount, and leaves any other comma to be refused', () => {
  expect(['1,00,000.50', '100,000', ' ₹ 1,500 ', '-1,000', '1500.5'].map(plainAmount)).toEqual(['100000.50', '100000', '1500', '-1000', '1500.5']);
  expect(['1,50', '12,3456', '1.500,00'].map(plainAmount)).toEqual(['1,50', '12,3456', '1.500,00']);
});
