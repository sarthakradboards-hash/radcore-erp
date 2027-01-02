import { expect, it } from 'vitest';
import { indianMobile } from '../whatsapp-send.tsx';
import { approvalIssues, holdChoiceState, NEW_DIRECT_INVOICE, newInvoiceSchema, quickBillSchema, rateAfterPrice, rateFor } from './quick-bill-values.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const line = (over: object = {}) => ({ itemId: id(1), qty: '2', rate: '500.00', discountPercent: '0', pick: { [id(2)]: '2' }, serials: [] as string[], ...over });
const noBuyer = { name: '', phone: '', addressLine1: '', city: '', pincode: '' };
const base = { mode: 'save', buyer: noBuyer, businessDate: '2026-11-22', locationId: id(3), customer: 'counter', partyId: '', contactPhone: '', notes: '', lines: [line()], payments: [] as object[] };
const pay = (over: object) => ({ method: 'cash', amount: '', accountId: '', reference: '', approvalCode: '', ...over });
const direct = () => newInvoiceSchema({ current: { name: '', address: '', stateCode: '' } });
const paths = (r: ReturnType<typeof quickBillSchema.safeParse>) => (r.success ? [] : r.error.issues.map((i) => i.path.join('.')));

it('sends the Counter customer as no party, and a named one with its id', () => {
  expect(quickBillSchema.parse(base).bill).not.toHaveProperty('partyId');
  expect(quickBillSchema.parse({ ...base, customer: 'named', partyId: id(9) }).bill).toHaveProperty('partyId', id(9));
  expect(paths(quickBillSchema.safeParse({ ...base, customer: 'named' }))).toEqual(['partyId']);
});

it('refuses a quantity of 0 or none on the line, with a message for it', () => {
  expect(paths(quickBillSchema.safeParse({ ...base, lines: [line({ qty: '0' })] }))).toEqual(['lines.0.qty']);
  expect(paths(quickBillSchema.safeParse({ ...base, lines: [line({ qty: '' })] }))).toContain('lines.0.qty');
  expect(quickBillSchema.safeParse({ ...base, lines: [line({ qty: '0.5', pick: { [id(2)]: '0.5' } })] }).success).toBe(true);
});

it('sends each line with its batches, and refuses a line with none on its quantity box', () => {
  expect(quickBillSchema.parse(base).bill.lines[0]).toEqual({ itemId: id(1), qty: '2', rate: '500.00', discountPercent: '0', batches: [{ batchId: id(2), qty: '2' }], serials: [] });
  expect(paths(quickBillSchema.safeParse({ ...base, lines: [line({ pick: {} })] }))).toEqual(['lines.0.qty']);
  expect(paths(quickBillSchema.safeParse({ ...base, lines: [line({ serials: ['SN-1'] })] }))).toEqual(['lines.0.qty']);
});

it('takes a quantity, rate and discount typed with spaces round them', () => {
  const sent = quickBillSchema.parse({ ...base, lines: [line({ qty: ' 2 ', rate: ' 500.00 ', discountPercent: ' 0 ' })] }).bill.lines[0];
  expect(sent).toMatchObject({ qty: '2', rate: '500.00', discountPercent: '0' });
});

it('never sends the list rate the screen remembers on a line, saved or held', () => {
  for (const mode of ['save', 'hold']) {
    expect(JSON.stringify(quickBillSchema.parse({ ...base, mode, lines: [line({ filled: '500.00' })] }).bill)).not.toContain('filled');
  }
});

it('sends cash, UPI and a bank transfer as bank payments with their account and reference, and a card by its approval code alone', () => {
  const out = quickBillSchema.parse({ ...base, payments: [
    pay({ amount: '300' }), pay({ method: 'upi', amount: '500', accountId: id(4), reference: 'UTR123' }), pay({ method: 'card', amount: '200', approvalCode: 'A1B2C3' }), pay({ method: 'bank', amount: '50', accountId: id(4) }),
  ] });
  expect(out.bill.payments).toEqual([
    { method: 'cash', amount: '300' }, { method: 'bank', amount: '500', accountId: id(4), reference: 'UTR123' }, { method: 'card', amount: '200', approvalCode: 'A1B2C3' }, { method: 'bank', amount: '50', accountId: id(4) },
  ]);
});

it('asks for what each payment needs, and refuses anything that reads as card digits', () => {
  expect(paths(quickBillSchema.safeParse({ ...base, payments: [pay({})] }))).toEqual(['payments.0.amount']);
  expect(paths(quickBillSchema.safeParse({ ...base, payments: [pay({ method: 'upi', amount: '5' })] }))).toEqual(['payments.0.accountId']);
  expect(paths(quickBillSchema.safeParse({ ...base, payments: [pay({ method: 'bank', amount: '5' })] }))).toEqual(['payments.0.accountId']);
  expect(paths(quickBillSchema.safeParse({ ...base, payments: [pay({ method: 'card', amount: '5' })] }))).toEqual(['payments.0.approvalCode']);
  expect(paths(quickBillSchema.safeParse({ ...base, payments: [pay({ method: 'card', amount: '5', approvalCode: '4111 1111 1111 1111' })] }))).toEqual(['payments.0.approvalCode']);
  expect(paths(quickBillSchema.safeParse({ ...base, payments: [pay({ method: 'upi', amount: '5', accountId: id(4), reference: '4111111111111111' })] }))).toEqual(['payments.0.reference']);
});

it('fills an empty rate box from the list, replaces what it filled when the list rate changes, and never touches a typed rate', () => {
  expect(rateAfterPrice('', null, '500.00')).toEqual({ rate: '500.00', filled: '500.00' });
  // filled, then the customer or day changes the list rate: the filled rate follows; with no list rate it is cleared
  expect(rateAfterPrice('500.00', '500.00', '450.00')).toEqual({ rate: '450.00', filled: '450.00' });
  expect(rateAfterPrice('500.00', '500.00', null)).toEqual({ rate: '', filled: null });
  // a rate someone typed (or edited) stays
  expect(rateAfterPrice('499.00', '500.00', '450.00')).toEqual({ rate: '499.00', filled: '500.00' });
  expect(rateAfterPrice('499.00', null, '450.00')).toEqual({ rate: '499.00', filled: null });
});

it('starts a new item from an empty box and fills its list rate at once, also when that rate was read before', () => {
  // item A filled 500, then item C whose rate (800) is already known: the old rate goes and 800 is in, in one step
  expect(rateFor(true, '500.00', '500.00', '800.00')).toEqual({ rate: '800.00', filled: '800.00' });
  // a new item with no list rate (or not read yet) leaves the box empty, even if a rate had been typed for the old one
  expect(rateFor(true, '499.00', null, null)).toEqual({ rate: '', filled: null });
  // the same item: a typed rate stays
  expect(rateFor(false, '499.00', '500.00', '800.00')).toEqual({ rate: '499.00', filled: '500.00' });
});

it('sends a held bill with its buyer only on a hold for the Counter customer, and asks for both a name and a mobile', () => {
  const buyer = { ...noBuyer, name: 'Asha', phone: '98765 43210', pincode: '400001' };
  expect(quickBillSchema.parse({ ...base, mode: 'hold', buyer })).toMatchObject({ mode: 'hold', buyer: { name: 'Asha', phone: '98765 43210', pincode: '400001' } });
  // an empty buyer is no buyer: the Counter customer pays in full
  expect(quickBillSchema.parse({ ...base, mode: 'hold' })).not.toHaveProperty('buyer');
  // a save, or a named customer, never carries one
  expect(quickBillSchema.parse({ ...base, buyer })).not.toHaveProperty('buyer');
  expect(quickBillSchema.parse({ ...base, mode: 'hold', customer: 'named', partyId: id(9), buyer })).not.toHaveProperty('buyer');
  expect(paths(quickBillSchema.safeParse({ ...base, mode: 'hold', buyer: { ...noBuyer, name: 'Asha' } }))).toEqual(['buyer.phone']);
  expect(paths(quickBillSchema.safeParse({ ...base, mode: 'hold', buyer: { ...buyer, pincode: '012345' } }))).toEqual(['buyer.pincode']);
});

it('on a hold neither asks for a card’s approval code nor sends it (the code is given when the bill is completed)', () => {
  const card = pay({ method: 'card', amount: '200' });
  expect(quickBillSchema.parse({ ...base, mode: 'hold', payments: [card] }).bill.payments).toEqual([{ method: 'card', amount: '200' }]);
  expect(quickBillSchema.parse({ ...base, mode: 'hold', payments: [{ ...card, approvalCode: 'A1B2C3' }] }).bill.payments).toEqual([{ method: 'card', amount: '200' }]);
  expect(paths(quickBillSchema.safeParse({ ...base, mode: 'save', payments: [card] }))).toEqual(['payments.0.approvalCode']);
});

it('draws the hold choice for a check, an override refusal, or a balance left by someone who may leave one, and defaults to hold for a check or a refusal', () => {
  const o = { issues: 0, refused: null, counter: true, mayCredit: true, leftOver: false } as const;
  expect(holdChoiceState(o)).toEqual({ shown: false, holdByDefault: false });
  expect(holdChoiceState({ ...o, issues: 1 })).toEqual({ shown: true, holdByDefault: true });
  expect(holdChoiceState({ ...o, leftOver: true })).toEqual({ shown: true, holdByDefault: false });
  // a balance for a named customer, or for someone who may not leave one, is not this choice's business
  expect(holdChoiceState({ ...o, leftOver: true, counter: false }).shown).toBe(false);
  expect(holdChoiceState({ ...o, leftOver: true, mayCredit: false }).shown).toBe(false);
  // an override refusal draws it and defaults to hold; a walk-in refusal only for someone who may leave a balance
  expect(holdChoiceState({ ...o, refused: 'override' })).toEqual({ shown: true, holdByDefault: true });
  expect(holdChoiceState({ ...o, refused: 'walk_in' })).toEqual({ shown: true, holdByDefault: true });
  expect(holdChoiceState({ ...o, refused: 'walk_in', mayCredit: false })).toEqual({ shown: false, holdByDefault: false });
});

it('leaves the Counter customer’s balance out of the checks that need an approval', () => {
  expect(approvalIssues(['over_limit', 'walk_in_pays_in_full', 'below_cost'])).toEqual(['over_limit', 'below_cost']);
  expect(approvalIssues(['walk_in_pays_in_full'])).toEqual([]);
});

it('takes a ten-digit Indian mobile with or without +91, and nothing else', () => {
  expect(['9876543210', '+91 98765 43210', '91-9876543210', '919876543210'].map(indianMobile)).toEqual(['9876543210', '9876543210', '9876543210', '9876543210']);
  // Ten digits are the whole number, even when they begin with 91.
  expect(['9123456789', '+919123456789', '919123456789'].map(indianMobile)).toEqual(['9123456789', '9123456789', '9123456789']);
  expect(['1234567890', '98765', '+1 9876543210', '', '91234567'].map(indianMobile)).toEqual([null, null, null, null, null]);
});

it('New invoice refuses an empty customer, and sends what is paid: all, part, or nothing on credit', () => {
  const filled = { ...NEW_DIRECT_INVOICE, locationId: id(3), lines: [line()] };
  expect(paths(direct().safeParse(filled))).toEqual(['partyId']);
  // Before the customer is chosen a line has no list rate yet: the customer is still asked for.
  expect(paths(direct().safeParse({ ...filled, lines: [line({ rate: '' })] }))).toEqual(['partyId', 'lines.0.rate']);
  const paid = (amounts: string[]) => direct().parse({ ...filled, partyId: id(9), payments: amounts.map((amount) => pay({ amount })) }).bill;
  expect(paid(['1050']).payments).toEqual([{ method: 'cash', amount: '1050' }]);
  expect(paid(['100']).payments).toEqual([{ method: 'cash', amount: '100' }]);
  expect(paid([])).toMatchObject({ partyId: id(9), payments: [] });
  expect(paid([])).not.toHaveProperty('buyer');
});

it('New invoice sends the handover only for sent goods, the ship-to only when typed, and a due date only when given (RAD-255)', () => {
  const filled = { ...NEW_DIRECT_INVOICE, locationId: id(3), partyId: id(9), lines: [line()] };
  const bill = (o: object) => direct().parse({ ...filled, ...o }).bill;
  expect([bill({}).handover, bill({}).dueDate]).toEqual([undefined, undefined]);
  expect(bill({ handover: 'sent', dueDate: '2026-12-01' })).toMatchObject({ handover: { to: 'sent' }, dueDate: '2026-12-01' });
  expect(bill({ handover: 'sent' }).handover).toEqual({ to: 'sent' });
  const shipTo = { name: 'Site', address: '3 Station Road', stateCode: '29' };
  expect(bill({ handover: 'sent', shipTo, courier: { name: 'Blue Dart', trackingNumber: '' } }).handover)
    .toEqual({ to: 'sent', shipTo, courier: { name: 'Blue Dart', trackingNumber: null } });
  expect(paths(direct().safeParse({ ...filled, handover: 'sent', shipTo: { ...shipTo, address: '' }, courier: { name: '', trackingNumber: 'AB1' } })))
    .toEqual(['shipTo.address', 'courier.name']);
});
