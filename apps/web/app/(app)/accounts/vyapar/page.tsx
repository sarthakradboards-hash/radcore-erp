'use client';
// The move from Vyapar (RAD-170; ADR-009 §14), under migration:write with import_files:write for the upload. Each
// step's section lands with its API: the parties (RAD-162's #529), the items (#544), then the opening stock (#553),
// the account balances (#558) the open documents (#765) and the TDS so far (#786).
import { vyaparPartiesContract } from '@radcore/lib-accounts/contract';
import { vyaparItemsContract } from '@radcore/lib-sales/contract';
import { listOpeningBalances } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { formatDate } from '@radcore/lib-common';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ImportStep } from './import-step.tsx';
import { OpeningBalancesStep } from './opening-balances-step.tsx';
import { OpeningDocumentsStep } from './opening-documents-step.tsx';
import { OpeningTdsStep } from './opening-tds-step.tsx';
import { OpeningStockStep } from './opening-stock-step.tsx';

/** The parties sheet's headings, as lib-accounts' row schema names them. They're the file's own words, so not translated. */
const PARTY_COLUMNS = ['Name', 'Type', 'GSTIN', 'PAN', 'State', 'Composition', 'Phone', 'Email', 'Address 1', 'Address 2', 'City', 'PIN',
  'Credit Days', 'Credit Limit'];
/** The items sheet's, as lib-sales' row schema names them. */
const ITEM_COLUMNS = ['SKU', 'Name', 'Category', 'HSN', 'GST Rate', 'Unit', 'Barcode', 'Serialised', 'Chassis', 'Purchase Price', 'Sale Price'];

export default function VyaparPage() {
  const { permissions } = useMe();
  const mayRun = permissions.includes('migration:write') && permissions.includes('import_files:write');
  const mayRead = permissions.includes('reports:read');
  // The cut-over date and the day the import closed come with the opening documents' list; the screens can't read
  // settings. Unread (no reports:read, or it failed), the steps still draw and the server refuses what's closed.
  const info = useApiQuery(listOpeningBalances, { filter: {}, limit: 1 }, { enabled: mayRead && mayRun });
  const closedOn = info.data?.closedOn ?? null;
  const cutOver = info.data?.cutOverDate;
  return (
    <>
      <h1>{t('books.vyapar.title')}</h1>
      <p>{t('books.vyapar.intro')}</p>
      {!mayRun ? <p>{t('books.vyapar.none')}</p> : mayRead && info.isPending ? <p>{t('loading')}</p> : closedOn !== null ? (
        <>
          <p role="status">{t('books.vyapar.closed', { date: formatDate(closedOn) })}</p>
          <p><Link href="/accounts/vyapar/opening">{t('books.vyapar.stock.see')}</Link></p>
          <p><Link href="/accounts/vyapar/documents">{t('books.vyapar.documents.see')}</Link></p>
        </>
      ) : (
        <>
          <ImportStep step={vyaparPartiesContract} title={t('books.vyapar.parties.title')} fileLabel={t('books.vyapar.parties.file')}
            checkLabel={t('books.vyapar.parties.check')}
            done={permissions.includes('parties:read') ? <p><Link href="/admin/parties">{t('books.vyapar.parties.see')}</Link></p> : null}>
            <p>{t('books.vyapar.parties.intro')}</p>
            <p>{t('books.vyapar.columns', { columns: PARTY_COLUMNS.join(', ') })}</p>
            <p>{t('books.vyapar.parties.cells')}</p>
          </ImportStep>
          <ImportStep step={vyaparItemsContract} title={t('books.vyapar.items.title')} fileLabel={t('books.vyapar.items.file')}
            checkLabel={t('books.vyapar.items.check')}
            done={(
              <>
                <p>{t('books.vyapar.items.done')}</p>
                {permissions.includes('items:read') ? <p><Link href="/admin/items">{t('books.vyapar.items.see')}</Link></p> : null}
                {permissions.includes('prices:read') ? <p><Link href="/admin/price-lists">{t('books.vyapar.items.seePrices')}</Link></p> : null}
              </>
            )}>
            <p>{t('books.vyapar.items.intro')}</p>
            <p>{t('books.vyapar.columns', { columns: ITEM_COLUMNS.join(', ') })}</p>
            <p>{t('books.vyapar.items.cells')}</p>
            <p>{t('books.vyapar.items.rates')}</p>
            <p>{t('books.vyapar.items.cost')}{permissions.includes('cost:read') ? null : ` ${t('books.vyapar.items.noCost')}`}</p>
            <p>{t('books.vyapar.items.prices')}</p>
          </ImportStep>
          <OpeningStockStep mayRead={mayRead} cutOver={cutOver} />
          <OpeningBalancesStep mayRead={mayRead} cutOver={cutOver} />
          <OpeningDocumentsStep mayRead={mayRead} cutOver={cutOver} />
          <OpeningTdsStep cutOver={cutOver} />
        </>
      )}
    </>
  );
}
