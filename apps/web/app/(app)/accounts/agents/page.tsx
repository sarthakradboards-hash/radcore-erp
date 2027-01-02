'use client';
// Agents (D-055, slice 1): the suppliers who earn commission, each on a percentage or a fixed amount per scooter. Read
// under agents:read; added, changed and switched off or on under agents:write.
import { findParties } from '@radcore/lib-accounts/contract';
import { formatMoney } from '@radcore/lib-common';
import { listAgentNames, listAgents, saveAgent } from '@radcore/lib-sales/contract';
import { useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { RadioField, TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { FailedNote } from '../../../../components/ui/page-state.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asWritten } from '../../admin/decimal.ts';
import { ConfirmDialog } from '../../admin/shared.tsx';
import { PickedField } from '../../sales/picked-field.tsx';
import { Commissions } from './commissions.tsx';

type Agent = z.output<typeof listAgents.output>['items'][number];

const refresh = [listAgents, listAgentNames];
const MESSAGES = { version_changed: t('books.agents.err.version_changed') };
const useSuppliers = (query: string) => useApiSearch(findParties, query, { params: { filter: { buysFrom: true, active: true } } });
const earns = (a: Agent) => (a.basis === 'percent' ? t('books.agents.percent', { figure: asWritten(a.figure) })
  : t('books.agents.fixed', { figure: formatMoney(a.figure) }));

/** A new agent, or `agent`'s terms changed. */
function TermsDialog({ agent, onDone }: { agent: Agent | null; onDone: () => void }) {
  const save = useApiMutation(saveAgent, { invalidates: refresh });
  return (
    <FormDialog onOpenChange={(open) => { if (!open) onDone(); }} title={agent === null ? t('books.agents.add') : t('books.agents.change', { name: agent.name })}
      schema={saveAgent.input} messages={MESSAGES} cancel={t('books.agents.keep')} action={t('books.agents.save')}
      defaultValues={agent === null ? { partyId: '', basis: 'percent', figure: '', active: true, version: null }
        : { partyId: agent.partyId, basis: agent.basis, figure: agent.figure, active: agent.active, version: agent.version }}
      onSubmit={async (v) => {
        await save.submit(v);
        onDone();
        later(t('books.agents.saved'));
      }}>
      {agent === null ? <PickedField name="partyId" label={t('books.agents.supplier')} hint={t('books.agents.supplier.hint')} initial={null}
        useSearch={useSuppliers} optionLabel={(p) => p.name} /> : null}
      <RadioField name="basis" label={t('books.agents.basis')} options={[
        { value: 'percent', label: t('books.agents.basis.percent') },
        { value: 'fixed', label: t('books.agents.basis.fixed') },
      ]} />
      <TextField name="figure" label={t('books.agents.figure')} inputMode="decimal" autoComplete="off" />
    </FormDialog>
  );
}

function Agents({ agents, mayWrite }: { agents: readonly Agent[]; mayWrite: boolean }) {
  const [changing, setChanging] = useState<Agent | null>(null);
  const flip = useApiMutation(saveAgent, { invalidates: refresh });
  // Asked first, so a refused switch says so: kept as the agent was when asked.
  const [switching, setSwitching] = useState<Agent | null>(null);
  const word = (a: Agent) => t(a.active ? 'books.agents.switchOff' : 'books.agents.switchOn', { name: a.name });
  if (agents.length === 0) return <p>{t('books.agents.empty')}</p>;
  return (
    <>
      <Table stack caption={t('books.agents.title')} rows={agents} rowKey={(r) => r.partyId} columns={[
        { header: t('books.agents.supplier'), rowHeader: true, cell: (r) => r.name },
        { header: t('books.agents.col.earns'), cell: earns },
        { header: t('books.agents.col.status'), cell: (r) => (r.active ? t('books.agents.on') : t('books.agents.off')) },
        mayWrite && { header: t('books.agents.col.actions'), cell: (r) => (
          <div className="kit-actions">
            <button type="button" className="kit-button" aria-label={t('books.agents.change', { name: r.name })} onClick={() => setChanging(r)}>{t('books.agents.change.short')}</button>
            <button type="button" className="kit-button" aria-label={word(r)} onClick={() => setSwitching(r)}>{t(r.active ? 'books.agents.switchOff.short' : 'books.agents.switchOn.short')}</button>
          </div>
        ) },
      ]} />
      {switching === null ? null : <ConfirmDialog open messages={MESSAGES} onOpenChange={(open) => { if (!open) setSwitching(null); }}
        title={`${word(switching)}?`} body={t(switching.active ? 'books.agents.switchOff.body' : 'books.agents.switchOn.body')} action={word(switching)}
        done={t('books.agents.saved')} onConfirm={async () => {
          await flip.submit({ partyId: switching.partyId, basis: switching.basis, figure: switching.figure, active: !switching.active, version: switching.version });
        }} />}
      {changing === null ? null : <TermsDialog key={changing.partyId} agent={changing} onDone={() => setChanging(null)} />}
    </>
  );
}

export default function AgentsPage() {
  const { permissions } = useMe();
  const mayRead = permissions.includes('agents:read');
  const mayWrite = permissions.includes('agents:write');
  const list = useApiQuery(listAgents, {}, { enabled: mayRead });
  const [adding, setAdding] = useState(false);
  return (
    <>
      <h1>{t('books.agents.title')}</h1>
      <p>{t('books.agents.intro')}</p>
      {!mayRead ? <p>{t('books.agents.none')}</p> : list.error !== null ? (
        <FailedNote error={list.error} retry={() => { void list.refetch(); }} />
      ) : list.data === undefined ? <p>{t('loading')}</p> : (
        <>
          {mayWrite ? (
            <div className="kit-actions">
              <button type="button" className="kit-button kit-button-primary" onClick={() => setAdding(true)}>{t('books.agents.add')}</button>
            </div>
          ) : null}
          <Agents agents={list.data.items} mayWrite={mayWrite} />
          {adding ? <TermsDialog agent={null} onDone={() => setAdding(false)} /> : null}
          <Commissions />
        </>
      )}
    </>
  );
}
