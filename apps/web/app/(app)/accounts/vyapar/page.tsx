'use client';
// The move from Vyapar (RAD-170; ADR-009 §14), under migration:write with import_files:write for the upload. Each
// step's section lands with its API; step 1 is the parties (RAD-162's #529).
import { vyaparPartiesContract } from '@radcore/lib-accounts/contract';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { ImportStep } from './import-step.tsx';

/** The parties sheet's headings, as lib-accounts' row schema names them. They're the file's own words, so not translated. */
const PARTY_COLUMNS = ['Name', 'Type', 'GSTIN', 'PAN', 'State', 'Composition', 'Phone', 'Email', 'Address 1', 'Address 2', 'City', 'PIN',
  'Credit Days', 'Credit Limit'];

export default function VyaparPage() {
  const { permissions } = useMe();
  const mayRun = permissions.includes('migration:write') && permissions.includes('import_files:write');
  return (
    <>
      <h1>{t('books.vyapar.title')}</h1>
      <p>{t('books.vyapar.intro')}</p>
      {!mayRun ? <p>{t('books.vyapar.none')}</p> : (
        <ImportStep step={vyaparPartiesContract} title={t('books.vyapar.parties.title')}
          result={permissions.includes('parties:read') ? { href: '/admin/parties', label: t('books.vyapar.seeParties') } : null}>
          <p>{t('books.vyapar.parties.intro')}</p>
          <p>{t('books.vyapar.parties.columns', { columns: PARTY_COLUMNS.join(', ') })}</p>
          <p>{t('books.vyapar.parties.cells')}</p>
        </ImportStep>
      )}
    </>
  );
}
