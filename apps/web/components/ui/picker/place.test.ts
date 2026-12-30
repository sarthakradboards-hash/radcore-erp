import { expect, it } from 'vitest';
import { listSide } from './place.ts';

const box = (top: number) => ({ top, bottom: top + 40 });

it('opens under the box when there is room', () => {
  expect(listSide(box(100), 56, 800, 200)).toEqual({ up: false, height: 320 });
});

it('opens upwards when the foot bar leaves too little below and there is more above', () => {
  expect(listSide(box(600), 56, 720, 400)).toEqual({ up: true, height: 320 });
});

it('stays below a box near the top, as tall as the room, and never under two rows', () => {
  expect(listSide(box(60), 56, 300, 400)).toEqual({ up: false, height: 196 });
  expect(listSide(box(60), 56, 120, 400)).toEqual({ up: false, height: 88 });
});

it('stays below when a short list fits there', () => {
  expect(listSide(box(600), 56, 720, 50)).toEqual({ up: false, height: 88 });
});
