'use client';
// The audit trail (RAD-57, M1-12, M1-13): two tabs, every saved change and the security events (sign-ins, password
// and second-factor changes, exports), each newest first, paged and filtered. Values arrive as the server sends them:
// personal data this person may not see is already masked, and a redacted one says "Hidden"; the screen never unmasks.
// Filters apply on "Show", so typing doesn't fetch, and each tab keeps its own while the other is open.
import { listAuditedTables, listAuditTrail, listSecurityEvents, findUsers } from '@radcore/lib-platform/contract';
import { addDays, dateString, formatMoment, indiaDate, isMasked } from '@radcore/lib-common';
import Link from 'next/link';
import { Tabs } from 'radix-ui';
import { Fragment, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { Picker } from '../../../../components/ui/picker/picker.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiList, useApiQuery, useApiSearch } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { Pii } from '../../../../components/ui/masked.tsx';
import { foldReason } from './fold.ts';
import { aKind, auditValue, columnName, recordHref, repeats, recordKey, saysLittle, tableName } from './words.ts';
import { MESSAGES } from '../shared.tsx';
import type { AdminUser, AuditRow, SecurityEvent, SecurityEventKind } from '../types.ts';

const range = { from: dateString(), to: dateString() };
const ordered = <T extends { from: string; to: string }>(f: T) => f.from <= f.to;
const changeFilters = z.object({
  ...range,
  tableName: z.string(),
  recordId: z.string().max(64),
  number: z.string().max(64),
  op: z.enum(['', 'insert', 'update', 'delete']),
}).refine(ordered, { error: t('admin.audit.err.range'), path: ['to'] });
const KINDS = ['sign_in', 'sign_in_failed', 'password_changed', 'second_factor_changed', 'export', 'download'] as const satisfies readonly SecurityEventKind[];
const eventFilters = z.object({ ...range, kind: z.enum(['', ...KINDS]) }).refine(ordered, { error: t('admin.audit.err.range'), path: ['to'] });

/** The last 30 days in India, the default range. */
function useLastMonth() {
  const [today] = useState(() => indiaDate(new Date()));
  return { from: addDays(today, -30), to: today };
}

type Principal = AuditRow['principal'];
const who = (p: Principal | null) => (p === null ? t('admin.events.noAccount') : p.kind === 'system' ? t('admin.audit.system', { name: p.id.replace(/^system:/, '') })
  : p.kind === 'link' ? t('admin.audit.link', { id: p.id }) : p.displayName ?? t('admin.audit.unknown'));

type Ref = AuditRow['refs'][string];
const ID = /^(user:)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** A record by its name or number, linked where it has a page; "an invoice" where the server gave neither. */
function Named({ id, found, kind }: { id: string; found: Ref; kind?: boolean }) {
  if (found.label === null) return <>{aKind(found.table)}</>;
  const href = recordHref(found.table, id);
  const name = href === null ? found.label : <Link href={href}>{found.label}</Link>;
  return kind === true ? <>{tableName(found.table)} {name}</> : <>{name}</>;
}

/** A row's record: its kind with its name or number, and for a line, what it is part of. */
function What({ r }: { r: AuditRow }) {
  const own = r.refs[r.recordId];
  const record = own === undefined ? `${tableName(r.tableName)} ${recordKey(r.tableName, r.recordId)}`.trim() : <Named id={r.recordId} found={own} kind />;
  const owner = r.ownerId === null ? undefined : r.refs[r.ownerId];
  if (r.ownerId === null || owner === undefined) return record;
  return <>{record}, {t('admin.audit.on')} <Named id={r.ownerId} found={owner} kind /></>;
}

/** One value in words, a mask shown as the kit's "Hidden" (words.ts). */
function Value({ table = '', column, v, refs = {} }: { table?: string; column: string; v: unknown; refs?: AuditRow['refs'] }) {
  // Several ids with commas (a setting that names places): each by its own name.
  const several = typeof v === 'string' && v.includes(',') ? v.split(',') : [];
  if (several.length > 1 && several.every((x) => ID.test(x))) {
    return <>{several.map((x, i) => <Fragment key={x}>{i === 0 ? '' : ', '}<Value table={table} column={column} v={x} refs={refs} /></Fragment>)}</>;
  }
  const id = typeof v === 'string' ? ID.exec(v)?.[2] : undefined;
  // A person's role is a key; the server names it.
  const role = column === 'role' && typeof v === 'string' ? refs[v]?.label : undefined;
  if (id === undefined) return <Pii value={role ?? auditValue(table, column, v)} />;
  const found = refs[id];
  return found === undefined ? <>{t('admin.audit.a')}</> : <Named id={id} found={found} />;
}

function Pairs({ pairs }: { pairs: readonly (readonly [string, string, ReactNode])[] }) {
  const list = (some: typeof pairs) => (
    <dl className="admin-changes">
      {some.map(([key, name, value]) => <div key={key}><dt>{name}</dt><dd>{value}</dd></div>)}
    </dl>
  );
  // A new record lists every field: the first few show, the rest open in place, so a row stays on one screen.
  if (pairs.length <= 4) return list(pairs);
  return (
    <>
      {list(pairs.slice(0, 3))}
      <details className="admin-more">
        <summary>{t('admin.audit.more', { n: String(pairs.length - 3) })}</summary>
        {list(pairs.slice(3))}
      </details>
    </>
  );
}

// A reason is up to 500 characters (lib-common's reason()). A long one starts folded, so the table stays readable;
// the native <details> opens it in place, by keyboard too, and nothing of it is ever hidden for good. Its summary is
// the first part and the body the rest (fold.ts), so the open reason reads once, in order; the "…" shows only while
// it's folded.
function Reason({ text }: { text: string | null }) {
  if (text === null) return <span className="kit-field-hint admin-no-reason">{t('admin.audit.reason.none')}</span>;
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
  { id: 'what', header: t('admin.audit.col.what'), cell: (r) => <What r={r} /> },
  { id: 'op', header: t('admin.audit.col.op'), cell: (r) => t(`admin.audit.op.${r.op}`) },
  { id: 'changes', header: t('admin.audit.col.changes'), cell: (r) => <Pairs pairs={Object.entries(r.changed)
    .filter(([column]) => !repeats(column, r.changed))
    // A new or deleted record lists every field: what says something comes first, before the fold.
    .toSorted(([, a], [, b]) => (r.op === 'update' ? 0 : saysLittle(a.new ?? a.old) - saysLittle(b.new ?? b.old)))
    .map(([column, { old: before, new: after }]) => {
      const value = (v: unknown) => <Value table={r.tableName} column={column} v={v} refs={r.refs} />;
      return [column, columnName(column), r.op === 'update' ? <>{value(before)} → {value(after)}</> : value(r.op === 'insert' ? after : before)] as const;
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
    cell: (e) => <Pairs pairs={Object.entries(e.detail).map(([k, v]) => [k, columnName(k), <Value key={k} column={k} v={v} />] as const)} /> },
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

/** A refusal the screen can word (range_too_long), said in the table's place with the filters still up; anything else
 * is the table's own alert. */
function refused(error: Error | null): ReactNode {
  const said = error instanceof ApiError ? MESSAGES[error.code] : undefined;
  return said === undefined ? undefined : <p role="alert" className="kit-form-alert">{said}</p>;
}

function Filters({ id, children }: { id: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="admin-toolbar admin-audit-bar">
      <h2 id={id} className="visually-hidden">{t('admin.audit.filters')}</h2>
      {children}
    </section>
  );
}

function ChangesTab({ active }: { active: boolean }) {
  const month = useLastMonth();
  const [applied, setApplied] = useState<z.infer<typeof changeFilters>>({ ...month, tableName: '', recordId: '', number: '', op: '' });
  const [person, setPerson] = useState<AdminUser | null>(null);
  const tables = useApiQuery(listAuditedTables, {}, { enabled: active }).data?.tables ?? [];
  const list = useApiList(listAuditTrail, { filter: {
    occurred: { from: applied.from, to: applied.to },
    ...(applied.tableName === '' ? {} : { tableName: applied.tableName }),
    ...(applied.recordId.trim() === '' ? {} : { recordId: applied.recordId.trim() }),
    ...(applied.number.trim() === '' ? {} : { number: applied.number.trim() }),
    ...(person === null ? {} : { principal: person.id }),
    ...(applied.op === '' ? {} : { op: applied.op }),
  } }, { enabled: active });
  return (
    <DataTable main caption={t('admin.audit.caption')} columns={changeColumns} rowKey={(r) => r.id} list={list} empty={t('admin.audit.empty')}
      instead={refused(list.error)}
      filtersOn={person !== null || applied.op !== '' || applied.tableName !== '' || applied.recordId.trim() !== '' || applied.number.trim() !== '' || applied.from !== month.from || applied.to !== month.to}
      tools={
      <Filters id="changes-filters">
        <PersonFilter person={person} onChange={setPerson} />
        <Form aria-labelledby="changes-filters" schema={changeFilters} filter defaultValues={applied} saved={false}
          onSubmit={async (f) => { setApplied(f); }}>
          <SelectField name="op" label={t('admin.audit.op')} placeholder={t('admin.audit.op.all')}
            options={(['insert', 'update', 'delete'] as const).map((o) => ({ value: o, label: t(`admin.audit.op.${o}`) }))} />
          <SelectField name="tableName" label={t('admin.audit.table')} placeholder={t('admin.audit.table.any')}
            options={tables.map((name) => ({ value: name, label: tableName(name) })).sort((x, y) => x.label.localeCompare(y.label))} />
          <TextField name="recordId" label={t('admin.audit.record')} autoComplete="off" />
          <TextField name="number" label={t('admin.audit.number')} autoComplete="off" />
          <TextField name="from" label={t('admin.audit.from')} type="date" />
          <TextField name="to" label={t('admin.audit.to')} type="date" />
          <SubmitButton>{t('admin.audit.apply')}</SubmitButton>
        </Form>
      </Filters>
      } />
  );
}

function EventsTab({ active }: { active: boolean }) {
  const month = useLastMonth();
  const [applied, setApplied] = useState<z.infer<typeof eventFilters>>({ ...month, kind: '' });
  const [person, setPerson] = useState<AdminUser | null>(null);
  const list = useApiList(listSecurityEvents, { filter: {
    occurred: { from: applied.from, to: applied.to },
    ...(person === null ? {} : { principal: person.id }),
    ...(applied.kind === '' ? {} : { kind: applied.kind }),
  } }, { enabled: active });
  return (
    <DataTable main caption={t('admin.events.caption')} columns={eventColumns} rowKey={(e) => e.id} list={list} empty={t('admin.audit.empty')}
      instead={refused(list.error)}
      filtersOn={person !== null || applied.kind !== '' || applied.from !== month.from || applied.to !== month.to}
      tools={
      <Filters id="events-filters">
        <PersonFilter person={person} onChange={setPerson} />
        <Form aria-labelledby="events-filters" schema={eventFilters} filter defaultValues={applied} saved={false}
          onSubmit={async (f) => { setApplied(f); }}>
          <SelectField name="kind" label={t('admin.events.col.kind')} placeholder={t('admin.audit.op.all')}
            options={KINDS.map((k) => ({ value: k, label: t(`admin.events.kind.${k}`) }))} />
          <TextField name="from" label={t('admin.audit.from')} type="date" />
          <TextField name="to" label={t('admin.audit.to')} type="date" />
          <SubmitButton>{t('admin.audit.apply')}</SubmitButton>
        </Form>
      </Filters>
      } />
  );
}

export default function AuditPage() {
  const [tab, setTab] = useState('changes');
  return (
    <>
      <h1>{t('admin.audit.title')}</h1>
      <p>{t('admin.audit.intro')}</p>
      <Tabs.Root value={tab} onValueChange={setTab} className="admin-tabs">
        <Tabs.List aria-label={t('admin.audit.title')} className="kit-actions admin-choices kit-tabs">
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
