import { dec } from '@radcore/lib-common';
import { describe, expect, it } from 'vitest';
import { addBalances, compareDay, figuresOfDocs, type Doc, type Figure } from './reconcile.ts';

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

  it('words a difference without repeating its own label, in rupees and the app’s dates', () => {
    const detail = (v: Parameters<typeof doc>[0], r: Parameters<typeof doc>[0] = {}) =>
      compareDay({ figures: [], docs: [doc(v)] }, { figures: [], docs: [doc(r)] }, DAY)[0]?.detail;
    expect(detail({ party: 'Ravi', amount: dec('84100') })).toMatch(/^Vyapar Ravi, RadCore .+; amount: Vyapar ₹84,100\.00, RadCore ₹/);
    expect(detail({}, { date: '2026-11-14' })).toBe('RadCore dates it 14-11-2026');
  });

  it('pairs bills two suppliers numbered alike by their party, and names the one missing', () => {
    const bill = (party: string, amount: string) => doc({ group: 'purchases', numbers: ['12'], party, amount: dec(amount) });
    const [a, b] = [bill('Asha', '105'), bill('Ravi', '210')];
    expect(documents([a, b], [b, a])).toEqual([]);
    expect(compareDay({ docs: [a, b], figures: [] }, { docs: [a], figures: [] }, DAY).map((x) => [x.issue, x.name]))
      .toEqual([['only_vyapar', '12 · Ravi']]);
  });

  it('calls it a date difference by party and total only within a week', () => {
    const other = (date: string) => documents([doc({ numbers: [''] })], [doc({ numbers: ['9'], date })]);
    expect([other('2026-11-08'), other('2026-11-05')]).toEqual([['date'], ['only_vyapar']]);
  });

  it('nets each party’s balance, so an advance matches in either column', () => {
    const net = (...nets: [string, string][]) => {
      const figures = new Map<string, Figure>();
      addBalances(figures, nets.map(([name, v]) => [name, dec(v)] as const));
      return [...figures.values()];
    };
    // Receivable −1,000 and Payable 1,000 are one net; a customer who supplies too is one balance.
    expect(rows(net(['Asha', '-1000'], ['Ravi', '100'], ['ravi ', '-30']), net(['Asha', '-1000'], ['Ravi', '70']))
      .filter((x) => x.needsReason)).toEqual([]);
    expect(rows(net(['Asha', '-1000']), net(['Asha', '-900'])).filter((x) => x.needsReason).map((x) => [x.figure, x.name]))
      .toEqual([['payable', ''], ['payable', 'Asha']]);
  });

  it('allows the ₹1 on no balance, receipt or payment', () => {
    const figures = ['sales.taxable', 'purchases.igst', 'balance', 'receipts', 'payments', 'receivable', 'payable'];
    const side = (value: string, round: string) => [...figures.map((f) => figure(f, value)), figure('round_off', round)];
    expect(rows(side('100.40', '0.40'), side('100', '0')).filter((x) => x.needsReason).map((x) => x.figure))
      .toEqual(['balance', 'receipts', 'payments', 'receivable', 'payable', 'round_off']);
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
