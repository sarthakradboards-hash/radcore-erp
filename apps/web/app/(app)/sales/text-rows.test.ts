import { describe, expect, it } from 'vitest';
import { rowIssues } from './text-rows.tsx';

const issue = (path: (string | number)[]) => ({ path, code: 'x', message: 'm' });

describe('a refusal’s paths on a form that mixes items and texts in one array', () => {
  const rows = [{ kind: 'section' }, { kind: 'item' }, { kind: 'note' }, { kind: 'item' }];
  it('puts an item’s issue on its row, counting past the section above it', () => {
    expect(rowIssues([issue(['lines', 0, 'qty']), issue(['lines', 1, 'itemId'])], rows).map((i) => i.path)).toEqual([['lines', 1, 'qty'], ['lines', 3, 'itemId']]);
  });
  it('puts a text’s issue on that text’s box, whatever field it names', () => {
    expect(rowIssues([issue(['texts', 1, 'afterLine']), issue(['texts', 0, 'text'])], rows).map((i) => i.path)).toEqual([['lines', 2, 'text'], ['lines', 0, 'text']]);
  });
  it('leaves other paths, and an index with no row, as they are', () => {
    expect(rowIssues([issue(['notes']), issue(['lines']), issue(['lines', 9, 'qty'])], rows).map((i) => i.path)).toEqual([['notes'], ['lines'], ['lines', 9, 'qty']]);
  });
});
