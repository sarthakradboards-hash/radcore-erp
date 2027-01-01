'use client';
// The agent a sale came through (D-055): an optional box over their names only; rates are never read here.
import { listAgentNames } from '@radcore/lib-sales/contract';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { SelectField } from '../../../components/ui/form/fields.tsx';
import { useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { NO_AGENT } from './agent-sent.ts';

/** `named` is the sale's own agent, still offered when since switched off. Drawn once the names are here, as a select
 * loses a chosen value whose option arrives later; not drawn at all while there is no agent to pick. */
export function AgentField({ named, asOrder = false }: { named?: { id: string; name: string } | null; asOrder?: boolean }) {
  const may = useMe().permissions.includes('sales:read');
  const items = useApiQuery(listAgentNames, {}, { enabled: may }).data?.items;
  if (items === undefined) return null;
  const all = named == null || items.some((a) => a.id === named.id) ? items : [...items, named];
  return all.length === 0 ? null : (
    <SelectField name="agentId" label={t('sales.agent')} options={[
      ...(asOrder ? [{ value: '', label: t('sales.agent.asOrder') }, { value: NO_AGENT, label: t('sales.agent.none') }]
        : [{ value: '', label: t('sales.agent.none') }]),
      ...all.map((a) => ({ value: a.id, label: a.name }))]} />
  );
}
