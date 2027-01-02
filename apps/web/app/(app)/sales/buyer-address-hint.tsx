'use client';
// The buyer's address an invoice this size will need (Rule 46), said on the order or booking before it is time to invoice.
// A hint only: the server judges it when the invoice is posted (buyer_details_required), by the same limit and basis.
import { getParty } from '@radcore/lib-accounts/contract';
import { dec, type DecimalInput, isMasked } from '@radcore/lib-common';
import { getB2cLimit } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';

/** The parts of the address still missing for a sale of this size; none for a registered buyer, who is named by GSTIN. */
export function missingForInvoice(party: { gstin: string | null; addressLine1: unknown; city: unknown; pincode: unknown },
  amounts: { total: DecimalInput; taxable?: DecimalInput | undefined }, read: { limit: string; basis: 'invoice_value' | 'taxable_value' }): string[] {
  const judged = read.basis === 'taxable_value' ? amounts.taxable : amounts.total;
  if (party.gstin !== null || judged === undefined || dec(judged).lt(read.limit)) return [];
  // A masked value is there, only not shown to this reader.
  const blank = (v: unknown) => !isMasked(v) && (typeof v !== 'string' || v.trim() === '');
  return ([['address', party.addressLine1], ['city', party.city], ['PIN code', party.pincode]] as const).filter(([, v]) => blank(v)).map(([k]) => k);
}

export function BuyerAddressHint({ partyId, total, taxable }: { partyId: string; total: DecimalInput; taxable?: DecimalInput }) {
  const { permissions } = useMe();
  const mayWrite = permissions.includes('parties:write');
  // Asked only by who may read both, so the order's and booking's pages don't meet a refusal.
  const may = permissions.includes('sales:read') && permissions.includes('parties:read');
  const read = useApiQuery(getB2cLimit, {}, { enabled: may }).data;
  const party = useApiQuery(getParty, { id: partyId }, { enabled: may }).data;
  const missing = read === undefined || party === undefined ? [] : missingForInvoice(party, { total, taxable }, read);
  if (missing.length === 0) return null;
  return (
    <p className="admin-notice">
      {t('sales.invoice.address.hint', { missing: missing.join(', ') })}{' '}
      {mayWrite ? <Link href={`/admin/parties/${partyId}`}>{t('sales.invoice.address.add')}</Link> : t('sales.invoice.address.ask')}
    </p>
  );
}
