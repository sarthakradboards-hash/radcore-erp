import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MarkForm } from './mark-form.tsx';

// A pick made in the server's HTML went back to GSTR-1 when the form took over (e2e-playwright on #549).
it('offers nothing to pick or type in the server’s HTML, which the form would overwrite', () => {
  const html = renderToString(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MarkForm)));
  expect(html).toContain('Mark a return filed');
  expect(html).not.toMatch(/<(select|input|button)\b/);
});
