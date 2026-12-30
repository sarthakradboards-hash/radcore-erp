'use client';
// The chart of accounts (RAD-100 on RAD-86's routes): every account, by type, with the account it sits under. A control
// account (receivables, payables, stock, GST) is posted only by its documents, never by a manual journal (M2-03); the
// screen says which they are, and the manual journal doesn't offer them.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { createAccount, listAccounts } from '@radcore/lib-accounts/contract';
import { ACCOUNT_TYPES } from '@radcore/lib-common';
import { useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import type { Account } from '../shared.tsx';
import { accountSchema, blankAccount, groups } from './account-values.ts';

const ADD_CODES = ['parent_not_group', 'duplicate_account', 'code_taken', 'system_account_insert'] as const;
const ADD_MESSAGES: Partial<Record<string, string>> = Object.fromEntries(ADD_CODES.map((c) => [c, t(`books.chart.err.${c}`)]));

/** Adds an ordinary account under a group (POST /accounts, accounts:write); it takes the group's type. */
function AddAccount({ accounts, onDone }: { accounts: readonly Account[]; onDone: () => void }) {
  const add = useApiMutation(createAccount, { invalidates: [listAccounts] });
  const options = groups(accounts).map((a) => ({ value: a.id, label: `${a.name} (${t(`books.type.${a.type}`)})` }));
  return (
    <FormDialog onOpenChange={(open) => { if (!open) onDone(); }} title={t('books.chart.add.title')} description={t('books.chart.add.body')}
      schema={accountSchema} defaultValues={blankAccount} messages={ADD_MESSAGES} cancel={t('books.chart.add.keep')}
      action={t('books.chart.add.save')} onSubmit={async (v) => {
        await add.submit(v);
        onDone();
        later(t('books.chart.add.done', { name: v.name }));
      }}>
      <TextField name="name" label={t('books.chart.add.name')} autoComplete="off" />
      <SelectField name="parentId" label={t('books.chart.add.parent')} placeholder={t('books.chart.add.parent.pick')} options={options} />
      <TextField name="code" label={t('books.chart.add.code')} hint={t('books.chart.add.code.hint')} autoComplete="off" />
    </FormDialog>
  );
}

function TypeTable({ type, accounts, nameOf }: { type: Account['type']; accounts: Account[]; nameOf: (id: string) => string }) {
  return (
    <Table caption={t(`books.type.${type}`)} rows={accounts} rowKey={(a) => a.id} columns={[
      { header: t('books.chart.name'), cell: (a) => a.active ? a.name : t('books.chart.off', { name: a.name }) },
      { header: t('books.chart.under'), cell: (a) => a.parentId === null ? '' : nameOf(a.parentId) },
      { header: t('books.chart.posting'), cell: (a) => t(a.control ? 'books.chart.control' : 'books.chart.manual') },
    ]} />
  );
}

export default function ChartPage() {
  const { permissions } = useMe();
  const mayRead = permissions.includes('journal:read');
  const q = useApiQuery(listAccounts, {}, { enabled: mayRead });
  const [adding, setAdding] = useState(false);
  const accounts = q.data?.items;
  if (!mayRead) return <PageState title={t('books.chart.title')} action={<HomeLink />}><p>{t('books.chart.none')}</p></PageState>;
  if (q.error !== null) return <p role="alert" className="kit-form-alert">{t('error.title')}</p>;
  if (accounts === undefined) return <p>{t('loading')}</p>;
  const nameOf = (id: string) => accounts.find((a) => a.id === id)?.name ?? '';
  return (
    <>
      <h1>{t('books.chart.title')}</h1>
      <p>{t('books.chart.intro')}</p>
      {permissions.includes('accounts:write') ? (
        <div className="kit-actions">
          <button type="button" className="kit-button kit-button-primary" onClick={() => setAdding(true)}>{t('books.chart.add')}</button>
        </div>
      ) : null}
      {adding ? <AddAccount accounts={accounts} onDone={() => setAdding(false)} /> : null}
      {ACCOUNT_TYPES.map((type) => {
        const ofType = accounts.filter((a) => a.type === type);
        return ofType.length === 0 ? null : <TypeTable key={type} type={type} accounts={ofType} nameOf={nameOf} />;
      })}
    </>
  );
}
