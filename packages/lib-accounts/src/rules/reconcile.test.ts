import { dec } from '@radcore/lib-common';
import { describe, expect, it } from 'vitest';
import { compareDay, figuresOfDocs, type Doc, type Figure } from './reconcile.ts';

const DAY = '2026-11-15';
const doc = (o: Partial<Doc> = {}): Doc => ({ group: 'sales', numbers: ['1'], date: DAY, party: 'Asha', account: '', taxable: dec('100'), amount: dec('105'),
  cgst: dec('2.5'), sgst: dec('2.5'), igst: dec('0'), cess: dec('0'), ...o });
const documents = (v: Doc[], r: Doc[]) => compareDay({ docs: v, figures: [] }, { docs: r, figures: [] }, DAY).map((x) => x.issue);
const figure = (figure: string, value: string): Figure => ({ figure, name: '', value: dec(value) });
const rows = (v: Figure[], r: Figure[]) => compareDay({ docs: [], figures: v }, { docs: [], figures: r }, DAY);

describe('the daily compare', () => {
  it('matches on number, then on party and total, whatever each system numbered it', () => {
    expect(documents([doc({ numbers: ['V-7'], party: '  asha ' })], [doc({ numbers: ['INV/1'] })])).toEqual([]);
  });

  it('lists a document in one system only, or differing in amount, party, tax head or date', () => {
    expect(documents([doc()], [])).toEqual(['only_vyapar']);
    expect(documents([], [doc()])).toEqual(['only_radcore']);
    expect(documents([doc({ amount: dec('205') })], [doc()])).toEqual(['amount']);
    expect(documents([doc({ party: 'Ravi' })], [doc()])).toEqual(['party']);
    expect(documents([doc({ cgst: dec('0'), sgst: dec('0'), igst: dec('5') })], [doc()])).toEqual(['tax_head']);
    expect(documents([doc()], [doc({ date: '2026-11-14' })])).toEqual(['date']);
    // Another day's document with no counterpart is that day's business, not this one's.
    expect(documents([], [doc({ date: '2026-11-14' })])).toEqual([]);
  });

  it('allows ₹1 only where the whole gap is the day’s round-off', () => {
    const needs = (v: string, r: string, roundV: string, roundR: string) => rows(
      [figure('sales.taxable', v), figure('round_off', roundV)], [figure('sales.taxable', r), figure('round_off', roundR)])
      .find((x) => x.figure === 'sales.taxable')?.needsReason;
    expect([needs('100.40', '100', '0.40', '0'), needs('100.40', '100', '0', '0'), needs('102', '100', '2', '0')]).toEqual([false, true, true]);
  });

  it('gives a stock value gap its reason, and totals a day with no document as zero', () => {
    expect(rows([figure('stock.value', '10')], [figure('stock.value', '12')])[0]).toMatchObject({ needsReason: true, reason: 'stock valuation' });
    expect(figuresOfDocs([], DAY).get('sales.count\n')?.value.toString()).toBe('0');
  });
});
