// What a customer owes, as the quick bill and a delivery's Validate dialog say it (RAD-278, D-024).
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { Balance } from './balance.tsx';

const seen = vi.hoisted(() => ({ permissions: [] as string[], toCollect: { outstanding: '0.00', overdue: '0.00' }, asked: false }));
vi.mock('../../../../components/shell/session-provider.tsx', () => ({ useMe: () => ({ permissions: seen.permissions }) }));
vi.mock('../../../../lib/api/query.ts', () => ({
  useApiQuery: (_c: unknown, _i: unknown, o: { enabled: boolean }) => {
    seen.asked = o.enabled;
    return { data: o.enabled ? { toCollect: seen.toCollect } : undefined };
  },
}));
const said = () => renderToStaticMarkup(<Balance partyId="p" />).replace(/<[^>]+>/g, '');
beforeEach(() => { seen.permissions = ['receivables:read']; seen.toCollect = { outstanding: '0.00', overdue: '0.00' }; });

it('says what the customer owes, and how much of it is overdue', () => {
  seen.toCollect = { outstanding: '12000.00', overdue: '2000.00' };
  expect(said()).toBe('This customer owes ₹12,000.00. ₹2,000.00 of it is overdue.');
});

it('says a customer owes nothing', () => {
  expect(said()).toBe('This customer owes nothing.');
});

it('shows and asks nothing without receivables:read', () => {
  seen.permissions = [];
  seen.toCollect = { outstanding: '12000.00', overdue: '0.00' };
  expect([said(), seen.asked]).toEqual(['', false]);
});
