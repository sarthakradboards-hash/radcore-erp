'use client';
// The audit trail (RAD-57, M1-12, M1-13): two tabs, every saved change and the security events (sign-ins, password
// and second-factor changes, exports), each newest first, paged and filtered. Values arrive as the server sends them:
// personal data this person may not see is already masked, and a redacted one says "Hidden"; the screen never unmasks.
// Filters apply on "Show", so typing doesn't fetch, and each tab keeps its own while the other is open.
import { listAuditedTables, listAuditTrail, listSecurityEvents, findUsers } from '@radcore/lib-platform/contract';
import { addDays, dateString, formatMoment, indiaDate, isMasked } from '@radcore/lib-common';
import { Tabs } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import { z } from 'zod';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { Picker } from '../../../../components/ui/picker/picker.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiList, useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { Pii } from '../../../../components/ui/masked.tsx';
import { foldReason } from './fold.ts';
import { auditValue, columnName, tableName } from './words.ts';
import { ChoiceButtons, MESSAGES } from '../shared.tsx';
import type { AdminUser, AuditOp, AuditRow, SecurityEvent, SecurityEventKind } from '../types.ts';

const range = { from: dateString(), to: dateString() };
const ordered = <T extends { from: string; to: string }>(f: T) => f.from <= f.to;
const changeFilters = z.object({
  ...range,
  tableName: z.string().regex(/^([a-z][a-z0-9_]{0,62})?$/, t('admin.audit.err.table')),
  recordId: z.string().max(64),
}).refine(ordered, { error: t('admin.audit.err.range'), path: ['to'] });
const eventFilters = z.object(range).refine(ordered, { error: t('admin.audit.err.range'), path: ['to'] });

/** The last 30 days in India, the default range. */
function useLastMonth() {
  const [today] = useState(() => indiaDate(new Date()));
  return { from: addDays(today, -30), to: today };
}

type Principal = AuditRow['principal'];
const who = (p: Principal | null) => (p === null ? t('admin.events.noAccount') : p.kind === 'system' ? t('admin.audit.system', { name: p.id.replace(/^system:/, '') })
  : p.kind === 'link' ? t('admin.audit.link', { id: p.id }) : p.displayName ?? t('admin.audit.unknown'));

/** One value in words, a mask shown as the kit's "Hidden" (words.ts). */
const Value = ({ table = '', column, v }: { table?: string; column: string; v: unknown }) => <Pii value={auditValue(table, column, v)} />;

function Pairs({ pairs }: { pairs: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="admin-changes">
      {pairs.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

// A reason is up to 500 characters (lib-common's reason()). A long one starts folded, so the table stays readable;
// the native <details> opens it in place, by keyboard too, and nothing of it is ever hidden for good. Its summary is
// the first part and the body the rest (fold.ts), so the open reason reads once, in order; the "…" shows only while
// it's folded.
function Reason({ text }: { text: string | null }) {
  if (text === null) return <span className="kit-field-hint">{t('admin.audit.reason.none')}</span>;
  const fold = foldReason(text);
  if (fold === null) return <span className="admin-reason">{text}</span>;
  return (
    <details className="admin-reason">
      <summary>{fold.start}<span className="admin-reason-more" aria-hidden="true">…</span></summary>
      {fold.rest}
    </details>
  );
}

const changeColumns: Column<AuditRow>[] = [
  { id: 'date', header: t('admin.audit.col.when'), cell: (r) => formatMoment(r.occurredAt) },
  { id: 'who', header: t('admin.audit.col.who'), cell: (r) => who(r.principal) },
  { id: 'what', header: t('admin.audit.col.what'), cell: (r) => `${tableName(r.tableName)} ${r.recordId}` },
  { id: 'op', header: t('admin.audit.col.op'), cell: (r) => t(`admin.audit.op.${r.op}`) },
  // A `_key` column is the matching form of the one beside it (sku_key of sku), so it isn't said twice.
  { id: 'changes', header: t('admin.audit.col.changes'), cell: (r) => <Pairs pairs={Object.entries(r.changed)
    .filter(([column]) => !(column.endsWith('_key') && column.slice(0, -4) in r.changed))
    .map(([column, { old: before, new: after }]) => {
      const value = (v: unknown) => <Value table={r.tableName} column={column} v={v} />;
      return [columnName(column), r.op === 'update' ? <>{value(before)} → {value(after)}</> : value(r.op === 'insert' ? after : before)] as const;
    })} /> },
  // Why, in the person's own words, when the change asked for a reason (RAD-36; e2e on #191 found it never showed).
  { id: 'reason', header: t('admin.audit.col.reason'), cell: (r) => <Reason text={r.reason} /> },
];

const eventColumns: Column<SecurityEvent>[] = [
  { id: 'date', header: t('admin.audit.col.when'), cell: (e) => formatMoment(e.occurredAt) },
  { id: 'who', header: t('admin.audit.col.who'), cell: (e) => who(e.principal) },
  { id: 'kind', header: t('admin.events.col.kind'), cell: (e) => t(`admin.events.kind.${e.kind}`) },
  // lib-platform's word for a request that named no device: an empty cell says it without repeating it down the column.
  { id: 'device', header: t('admin.sessions.col.device'), cell: (e) => (e.device === 'Unknown device' ? '' : e.device) },
  { id: 'detail', header: t('admin.events.col.detail'),
    cell: (e) => <Pairs pairs={Object.entries(e.detail).map(([k, v]) => [columnName(k), <Value key={k} column={k} v={v} />] as const)} /> },
];

/** The "changed by" filter: the kit's Picker over the people list, and a way back to everyone. */
function PersonFilter({ person, onChange }: { person: AdminUser | null; onChange: (p: AdminUser | null) => void }) {
  const [query, setQuery] = useState('');
  const found = useApiSearch(findUsers, query);
  return (
    <>
      <Picker label={t('admin.audit.who')} query={query} onQueryChange={setQuery} options={found.items}
        loading={found.isFetching} error={found.error} value={person} onChange={onChange}
        optionKey={(u) => u.id} optionLabel={(u) => u.displayName} optionDetail={(u) => (isMasked(u.email) ? null : u.email)} />
      {person === null ? null : <button type="button" className="kit-button" onClick={() => onChange(null)}>{t('admin.sessions.clear')}</button>}
    </>
  );
}

/** A refusal the screen can word (range_too_long) is said in words in place of the table; anything else is the
 * table's own alert. */
function Refused({ error, children }: { error: Error | null; children: ReactNode }) {
  const said = error instanceof ApiError ? MESSAGES[error.code] : undefined;
  return said === undefined ? children : <p role="alert" className="kit-form-alert">{said}</p>;
}

function Filters({ id, children }: { id: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="admin-toolbar">
      <h2 id={id} className="visually-hidden">{t('admin.audit.filters')}</h2>
      {children}
    </section>
  );
}

function ChangesTab({ active }: { active: boolean }) {
  const month = useLastMonth();
  const [applied, setApplied] = useState({ ...month, tableName: '', recordId: '' });
  const [op, setOp] = useState<'all' | AuditOp>('all');
  const [person, setPerson] = useState<AdminUser | null>(null);
  const tables = useApiQuery(listAuditedTables, {}, { enabled: active }).data?.tables ?? [];
  const list = useApiList(listAuditTrail, { filter: {
    occurred: { from: applied.from, to: applied.to },
    ...(applied.tableName === '' ? {} : { tableName: applied.tableName }),
    ...(applied.recordId.trim() === '' ? {} : { recordId: applied.recordId.trim() }),
    ...(person === null ? {} : { principal: person.id }),
    ...(op === 'all' ? {} : { op }),
  } }, { enabled: active });
  return (
    <>
      <Filters id="changes-filters">
        <Form aria-labelledby="changes-filters" schema={changeFilters} filter defaultValues={applied} saved={false}
          onSubmit={async (f) => { setApplied(f); }}>
          <div className="admin-filters">
            <TextField name="from" label={t('admin.audit.from')} type="date" />
            <TextField name="to" label={t('admin.audit.to')} type="date" />
            <TextField name="tableName" label={t('admin.audit.table')} hint={t('admin.audit.table.hint')} list="audit-tables" autoComplete="off" />
            <TextField name="recordId" label={t('admin.audit.record')} autoComplete="off" />
          </div>
          <datalist id="audit-tables">{tables.map((name) => <option key={name} value={name} />)}</datalist>
          <SubmitButton>{t('admin.audit.apply')}</SubmitButton>
        </Form>
        <PersonFilter person={person} onChange={setPerson} />
        <ChoiceButtons<'all' | AuditOp> label={t('admin.audit.op')} value={op} onChange={setOp} options={[
          { value: 'all', label: t('admin.audit.op.all') }, { value: 'insert', label: t('admin.audit.op.insert') },
          { value: 'update', label: t('admin.audit.op.update') }, { value: 'delete', label: t('admin.audit.op.delete') },
        ]} />
      </Filters>
      <Refused error={list.error}>
        <DataTable caption={t('admin.audit.caption')} columns={changeColumns} rowKey={(r) => r.id} list={list} empty={t('admin.audit.empty')} />
      </Refused>
    </>
  );
}

const KINDS: readonly SecurityEventKind[] = ['sign_in', 'sign_in_failed', 'password_changed', 'second_factor_changed', 'export', 'download'];

function EventsTab({ active }: { active: boolean }) {
  const month = useLastMonth();
  const [applied, setApplied] = useState(month);
  const [kind, setKind] = useState<'all' | SecurityEventKind>('all');
  const [person, setPerson] = useState<AdminUser | null>(null);
  const list = useApiList(listSecurityEvents, { filter: {
    occurred: applied,
    ...(person === null ? {} : { principal: person.id }),
    ...(kind === 'all' ? {} : { kind }),
  } }, { enabled: active });
  return (
    <>
      <Filters id="events-filters">
        <Form aria-labelledby="events-filters" schema={eventFilters} filter defaultValues={applied} saved={false}
          onSubmit={async (f) => { setApplied(f); }}>
          <div className="admin-filters">
            <TextField name="from" label={t('admin.audit.from')} type="date" />
            <TextField name="to" label={t('admin.audit.to')} type="date" />
          </div>
          <SubmitButton>{t('admin.audit.apply')}</SubmitButton>
        </Form>
        <PersonFilter person={person} onChange={setPerson} />
        <ChoiceButtons<'all' | SecurityEventKind> label={t('admin.events.col.kind')} value={kind} onChange={setKind}
          options={[{ value: 'all', label: t('admin.audit.op.all') }, ...KINDS.map((k) => ({ value: k, label: t(`admin.events.kind.${k}`) }))]} />
      </Filters>
      <Refused error={list.error}>
        <DataTable caption={t('admin.events.caption')} columns={eventColumns} rowKey={(e) => e.id} list={list} empty={t('admin.audit.empty')} />
      </Refused>
    </>
  );
}

export default function AuditPage() {
  const [tab, setTab] = useState('changes');
  return (
    <>
      <h1>{t('admin.audit.title')}</h1>
      <p>{t('admin.audit.intro')}</p>
      <Tabs.Root value={tab} onValueChange={setTab} className="admin-tabs">
        <Tabs.List aria-label={t('admin.audit.title')} className="kit-actions admin-choices">
          <Tabs.Trigger value="changes" className="kit-button">{t('admin.audit.tab.changes')}</Tabs.Trigger>
          <Tabs.Trigger value="events" className="kit-button">{t('admin.audit.tab.events')}</Tabs.Trigger>
        </Tabs.List>
        {/* Both stay mounted, so each keeps its filters; only the open one fetches. */}
        <Tabs.Content value="changes" forceMount hidden={tab !== 'changes'}><ChangesTab active={tab === 'changes'} /></Tabs.Content>
        <Tabs.Content value="events" forceMount hidden={tab !== 'events'}><EventsTab active={tab === 'events'} /></Tabs.Content>
      </Tabs.Root>
    </>
  );
}
