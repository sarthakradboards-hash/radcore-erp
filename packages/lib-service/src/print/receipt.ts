// A job's inbound receipt (ADR-011 §11, W1 RAD-180): what the customer left with us, for them to keep and bring back.
// The customer by name only: a printout never carries a phone or email (the architect on RAD-120). The issuer is
// today's company profile.
import { getCompanyProfile } from '@radcore/lib-accounts';
import { formatDate, formatMoment } from '@radcore/lib-common';
import type { PrintBlock, PrintDef } from '@radcore/lib-platform';
import { jobById } from '../services/jobs.ts';

const WARRANTY: Record<string, string> = { warranty: 'Under warranty', out_of_warranty: 'Out of warranty', non_warranty: 'Non-warranty' };

const receiptOf = async (ctx: Parameters<PrintDef<unknown>['read']>[0], id: string) => {
  const job = await jobById(ctx, { id });
  const { company } = await getCompanyProfile(ctx);
  return { ...job, company };
};

export const jobReceiptPrint: PrintDef<Awaited<ReturnType<typeof receiptOf>>> = {
  read: receiptOf,
  title: (m) => `Service receipt ${m.number ?? ''}`,
  layout: (m) => {
    const c = m.company;
    const address = c === null ? '' : [c.addressLine1, c.addressLine2, c.city, c.pincode].filter((x) => x !== null && x !== '').join(', ');
    const pairs: [string, string][] = [['Service No.', m.number ?? '—'], ['Received', formatMoment(m.receivedAt)], ['Customer', m.customer ?? '—'],
      ['Model', m.model], ...(m.serialNo === null ? [] : [['Serial no.', m.serialNo] as [string, string]]),
      ...(m.colour === null ? [] : [['Colour', m.colour] as [string, string]]),
      ['Warranty', `${WARRANTY[m.warranty] ?? m.warranty}${m.soldOn === null ? '' : `, sold on ${formatDate(m.soldOn)}`}`],
      ['Left with it', m.itemsLeft.length === 0 ? 'Nothing' : m.itemsLeft.join(', ')]];
    const blocks: PrintBlock[] = [
      ...(c === null ? [] : [{ kind: 'text', text: c.legalName, bold: true, align: 'center' } as const,
        ...(address === '' ? [] : [{ kind: 'text', text: address, small: true, align: 'center' } as const])]),
      { kind: 'heading', text: 'Service receipt' },
      { kind: 'pairs', rows: pairs },
      { kind: 'text', text: 'Issue', bold: true },
      { kind: 'text', text: m.issue },
      ...(m.note === null ? [] : [{ kind: 'text', text: m.note, small: true } as const]),
      { kind: 'rule' },
      { kind: 'text', text: 'Signed at the desk by the customer and the receiver. Bring this receipt, or the Service No., to collect.', small: true },
    ];
    return blocks;
  },
};
