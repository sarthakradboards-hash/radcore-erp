import { renderToStaticMarkup } from 'react-dom/server';
import { z } from 'zod';
import { Form } from '../../../../components/ui/form/form.tsx';
import { expect, it, vi } from 'vitest';
import { offeredPlace, ReturnPlaceField, stale, usePlaces } from './shared.tsx';

const list = vi.hoisted(() => ({ now: {} as object }));
const failedRead = { items: [], isPending: false, isFetchedAfterMount: true, error: new Error('down'), refetch: () => {} };

vi.mock('../../../../lib/api/query.ts', () => ({
  useApiQuery: () => ({ data: undefined, isPending: false }),
  useApiList: () => list.now,
}));

const render = () => renderToStaticMarkup(
    <Form aria-label="Return" schema={z.any()} defaultValues={{ locationId: '7', lines: [{ serials: ['A'] }] }} onSubmit={async () => {}}>
      <ReturnPlaceField current="7" label="Place" placeholder="Pick" />
    </Form>);

it('says the places could not be loaded, and keeps the saved one (RAD-278)', () => {
  list.now = failedRead;
  const html = render();
  expect(html).toContain('The places couldn’t be loaded.');
  expect(html).not.toContain('Add one under Locations');
  expect(html).toContain('value="7"');
});

it('keeps the saved place in the box while the places are read again', () => {
  list.now = { ...failedRead, isPending: true, error: null };
  expect(render()).toContain('value="7"');
});

it('keeps a form up while a failed list is read again, so the two never take turns for ever', () => {
  list.now = { ...failedRead, isPending: true, error: null };
  let seen: ReturnType<typeof usePlaces> | undefined;
  function Gate() { seen = usePlaces(''); return null; }
  renderToStaticMarkup(<Gate />);
  expect(seen).toMatchObject({ ready: false, settled: true });
});

it('fills the usual place if it is offered, else the only one, and drops a vehicle’s place once it is unticked', () => {
  const one = [{ value: 'rejects' }];
  const two = [{ value: 'shop' }, { value: 'rejects' }];
  expect([offeredPlace(two, 'shop'), offeredPlace(one, 'shop'), offeredPlace(two, undefined)]).toEqual(['shop', 'rejects', undefined]);
  const filled = { held: true, value: 'rejects' };
  expect([stale(filled, false, 'rejects'), stale(filled, false, 'shop'), stale(filled, true, 'rejects'), stale(null, false, 'rejects')]).toEqual([true, false, false, false]);
});
