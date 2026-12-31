import { expect, it } from 'vitest';
import { listSide } from './place.ts';

const box = (top: number) => ({ top, bottom: top + 40 });

it('opens under the box when there is room', () => {
  expect(listSide(box(100), 56, 800, 200)).toEqual({ up: false, edge: 144, height: 320 });
});

it('opens upwards when the foot bar leaves too little below and there is more above', () => {
  expect(listSide(box(600), 56, 720, 400)).toEqual({ up: true, edge: 596, height: 320 });
});

it('stays below a box near the top, as tall as the room there is', () => {
  expect(listSide(box(60), 56, 300, 400)).toEqual({ up: false, edge: 104, height: 196 });
});

it('stays below when a short list fits there', () => {
  expect(listSide(box(600), 56, 720, 50)).toEqual({ up: false, edge: 644, height: 76 });
});

// A phone's keyboard on a scrolled page: the visible part runs from 300 to 550.
it.each([
  ['a box in the upper part opens down', 320, { up: false, edge: 364, height: 186 }],
  ['a box at the foot opens up', 500, { up: true, edge: 496, height: 196 }],
  ['a box scrolled out above keeps the list at the top of the visible part', 100, { up: false, edge: 300, height: 250 }],
  ['a box out of sight below keeps the list at the foot of the visible part', 700, { up: true, edge: 550, height: 250 }],
])('%s', (_, at, placed) => {
  expect(listSide(box(at), 300, 550, 400)).toEqual(placed);
});

it('keeps two rows in view when there is hardly room on either side', () => {
  expect(listSide(box(60), 56, 120, 400)).toEqual({ up: false, edge: 56, height: 64 });
});
