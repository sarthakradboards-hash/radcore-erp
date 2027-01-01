import { renderToStaticMarkup } from 'react-dom/server';
import { z } from 'zod';
import { Form } from '../../../../components/ui/form/form.tsx';
import { expect, it, vi } from 'vitest';
import { ReturnPlaceField } from './shared.tsx';

vi.mock('../../../../lib/api/query.ts', () => ({
  useApiQuery: () => ({ data: undefined, isPending: false }),
  useApiList: () => ({ items: [], isPending: false, error: new Error('down'), refetch: () => {} }),
}));

it('says the places could not be loaded, and keeps the saved one (RAD-278)', () => {
  const html = renderToStaticMarkup(
    <Form aria-label="Return" schema={z.any()} defaultValues={{ locationId: '7', lines: [{ serials: ['A'] }] }} onSubmit={async () => {}}>
      <ReturnPlaceField current="7" label="Place" placeholder="Pick" />
    </Form>);
  expect(html).toContain('The places couldn’t be loaded.');
  expect(html).not.toContain('Add one under Locations');
  expect(html).toContain('value="7"');
});
