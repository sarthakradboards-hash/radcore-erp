'use client';
// The job register (RAD-189, ADR-011 §11): every received job, open or closed, in one table that replaces the Excel sheet.
// Filters: search, open or closed, technician, the dates it came in, warranty and days open. Received, stage and warranty
// sort. Service No and Stage are always shown; the other columns are the person's to choose. No price or contact is
// here: the API sends none (a technician reads the same list, at their own jobs).
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { formatMoment } from '@radcore/lib-common';
import { DAYS_OPEN_BANDS, jobRegisterExport, listJobRegister, WARRANTIES, getTechnicians } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useId, useState, useSyncExternalStore } from 'react';
import type { z } from 'zod';
import { isHalf } from '../../../../components/ui/form/whole-date.ts';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { SearchBox } from '../../../../components/ui/form/search-box.tsx';
import { DataTable, type Column, type SortOf } from '../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { PageHead } from '../../../../components/ui/page/page-head.tsx';
import { ExportButton } from '../../accounts/reports/export-button.tsx';
import { ChoiceButtons } from '../../admin/shared.tsx';

type Row = z.output<typeof listJobRegister.output>['items'][number];
type Sort = SortOf<typeof listJobRegister>;
type Show = 'all' | 'open' | 'closed';
const OPTIONAL = ['customer', 'model', 'serial', 'issue', 'warranty', 'technician', 'received', 'closed', 'days'] as const;
type Optional = (typeof OPTIONAL)[number];
const REMEMBERED = 'radcore.workshop.register.columns';
const DEFAULT_COLUMNS: readonly Optional[] = ['customer', 'model', 'issue', 'warranty', 'received', 'days'];
// The person's column choice is theirs to keep, in this browser: the server has none, so the first paint shows the default.
const watchers = new Set<() => void>();
const watch = (f: () => void) => { watchers.add(f); return () => { watchers.delete(f); }; };
// What the person chose is kept here too, so the control works when storage refuses; storage is only the memory across visits.
let chosen: string | null = null;
const saved = (): string | null => { if (chosen !== null) return chosen; try { return localStorage.getItem(REMEMBERED); } catch { return null; } };
const keep = (text: string) => {
  chosen = text;
  try { localStorage.setItem(REMEMBERED, text); } catch { /* storage may be off: the choice then lasts until reload */ }
  for (const f of watchers) f();
};
const columnsOf = (text: string | null): ReadonlySet<Optional> => {
  try {
    const list: unknown = text === null ? null : JSON.parse(text);
    return new Set(Array.isArray(list) ? OPTIONAL.filter((c) => list.includes(c)) : DEFAULT_COLUMNS);
  } catch { return new Set(DEFAULT_COLUMNS); }
};
const status = (s: string) => t(`jobs.status.${s}` as MessageKey);

function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: readonly { value: string; label: string }[] }) {
  const id = useId();
  return (
    <div className="kit-list-group">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.currentTarget.value)}>
        <option value="">{t('jobs.register.any')}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}

/** Left to the browser, so a half-typed date stays in the box; only a whole or an empty one reaches the list. */
function DateBox({ label, onChange }: { label: string; onChange: (v: string) => void }) {
  const id = useId();
  const [half, setHalf] = useState(false);
  const read = (box: HTMLInputElement) => {
    setHalf(isHalf(box));
    if (!isHalf(box)) onChange(box.value);
  };
  return (
    <div className="kit-field">
      <label htmlFor={id}>{label}</label>
      {/* Blur too: a date half-typed from empty changes no value, and Firefox marks it only once the box is left. */}
      <input id={id} type="date" onChange={(e) => read(e.currentTarget)} onBlur={(e) => read(e.currentTarget)}
        {...(half ? { 'aria-invalid': true, 'aria-describedby': `${id}e` } : {})} />
      {half ? <p id={`${id}e`} role="alert" className="kit-field-error">{t('kit.form.partialDate')}</p> : null}
    </div>
  );
}

export default function JobRegisterPage() {
  const perms = useMe().permissions;
  const may = perms.includes('jobs:read');
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [warranty, setWarranty] = useState('');
  const [payment, setPayment] = useState('');
  const [band, setBand] = useState('');
  const [technician, setTechnician] = useState('');
  const [typed, setTyped] = useState({ from: '', to: '' });
  // The range the list asks for: a reversed one is refused, and the list stays as it was.
  const [{ from, to }, setRange] = useState(typed);
  const setDates = (next: typeof typed) => {
    setTyped(next);
    if (next.from === '' || next.to === '' || next.from <= next.to) setRange(next);
  };
  const [sort, setSort] = useState<Sort>({ column: 'receivedAt', desc: true });
  const shown = columnsOf(useSyncExternalStore(watch, saved, () => null));
  const choose = (next: ReadonlySet<Optional>) => {
    keep(JSON.stringify([...next]));
  };
  const reversed = typed.from !== '' && typed.to !== '' && typed.from > typed.to;
  const people = useApiQuery(getTechnicians, {}, { enabled: perms.includes('jobs:assign') }).data?.technicians ?? [];
  const filter = {
    ...(search === '' ? {} : { search }), ...(show === 'all' ? {} : { state: show }), ...(warranty === '' ? {} : { warranty: warranty as (typeof WARRANTIES)[number] }),
    ...(payment === '' ? {} : { payment: payment as 'paid' | 'unpaid' }),
    ...(band === '' ? {} : { band: band as (typeof DAYS_OPEN_BANDS)[number] }), ...(technician === '' ? {} : { technician }),
    ...(from === '' ? {} : { from }), ...(to === '' ? {} : { to }),
  };
  const list = useApiList(listJobRegister, { filter, sort }, { enabled: may });
  const all: Record<Optional, Column<Row, 'receivedAt' | 'status' | 'warranty'>> = {
    customer: { id: 'customer', header: t('jobs.queue.col.customer'), cell: (j) => j.customer ?? '—' },
    model: { id: 'model', header: t('jobs.queue.col.model'), cell: (j) => j.model },
    serial: { id: 'serial', header: t('jobs.register.col.serial'), cell: (j) => j.serialNo ?? '—' },
    issue: { id: 'issue', header: t('jobs.queue.col.issue'), cell: (j) => j.issue },
    warranty: { id: 'warranty', header: t('jobs.queue.col.warranty'), sortable: true, cell: (j) => t(`jobs.warranty.${j.warranty}` as MessageKey) },
    technician: { id: 'technician', header: t('jobs.register.col.technician'), cell: (j) => j.technician?.displayName ?? '—' },
    received: { id: 'receivedAt', header: t('jobs.queue.col.received'), sortable: true, cell: (j) => formatMoment(j.receivedAt) },
    closed: { id: 'closed', header: t('jobs.register.col.closed'), cell: (j) => (j.closedAt === null ? '—' : formatMoment(j.closedAt)) },
    days: { id: 'days', header: t('jobs.register.col.days'), cell: (j) => (j.band === null ? String(j.daysOpen) : t('jobs.register.days', { n: String(j.daysOpen), band: t(`jobs.register.band.${j.band}` as MessageKey) })) },
  };
  const columns: Column<Row, 'receivedAt' | 'status' | 'warranty'>[] = [
    { id: 'number', header: t('jobs.queue.col.number'), cell: (j) => <Link href={`/workshop/jobs/${j.id}`}>{j.number ?? '—'}</Link> },
    { id: 'status', header: t('jobs.queue.col.status'), sortable: true, cell: (j) => status(j.status) },
    ...OPTIONAL.filter((c) => shown.has(c)).map((c) => all[c]),
  ];
  if (!may) return <PageState title={t('jobs.register.title')} action={<HomeLink />}><p>{t('jobs.cannot')}</p></PageState>;
  return (
    <>
      <PageHead title={t('jobs.register.title')} intro={t('jobs.register.intro')} />
      <ChoiceButtons<Show> label={t('jobs.register.state')} value={show} onChange={setShow} options={[
        { value: 'all', label: t('jobs.register.state.all') }, { value: 'open', label: t('jobs.register.state.open') },
        { value: 'closed', label: t('jobs.register.state.closed') }]} />
      {reversed ? <p role="alert" className="kit-form-alert">{t('jobs.register.reversed')}</p> : null}
      <details>
        <summary>{t('jobs.register.columns')}</summary>
        <fieldset>
          <legend>{t('jobs.register.columns.legend')}</legend>
          {OPTIONAL.map((c) => (
            <label key={c} className="kit-check-row">
              <input type="checkbox" checked={shown.has(c)} onChange={(e) => {
                const next = new Set(shown);
                if (e.currentTarget.checked) next.add(c); else next.delete(c);
                choose(next);
              }} />
              {t(`jobs.register.pick.${c}` as MessageKey)}
            </label>
          ))}
        </fieldset>
      </details>
      <ExportButton contract={jobRegisterExport} filter={filter} />
      <DataTable main rowFilter={false} filtersOn={Object.keys(filter).length > 0} caption={t('jobs.register.title')} columns={columns} rowKey={(j) => j.id} list={list} sort={sort} onSortChange={setSort}
        empty={t('jobs.register.empty')} tools={<>
        <SearchBox compact label={t('jobs.register.search')} action={t('jobs.register.apply')} onSearch={setSearch} />
        <Pick label={t('jobs.queue.col.warranty')} value={warranty} onChange={setWarranty}
          options={WARRANTIES.map((w) => ({ value: w, label: t(`jobs.warranty.${w}` as MessageKey) }))} />
        {perms.includes('jobs:reports') ? <Pick label={t('jobs.register.payment')} value={payment} onChange={setPayment}
          options={(['paid', 'unpaid'] as const).map((p) => ({ value: p, label: t(`jobs.register.payment.${p}` as MessageKey) }))} /> : null}
        <Pick label={t('jobs.register.col.days')} value={band} onChange={setBand}
          options={DAYS_OPEN_BANDS.map((b) => ({ value: b, label: t(`jobs.register.band.${b}` as MessageKey) }))} />
        {perms.includes('jobs:assign') ? <Pick label={t('jobs.register.col.technician')} value={technician} onChange={setTechnician}
          options={people.map((p) => ({ value: p.userId, label: p.name }))} /> : null}
        <DateBox label={t('jobs.register.from')} onChange={(v) => setDates({ ...typed, from: v })} />
        <DateBox label={t('jobs.register.to')} onChange={(v) => setDates({ ...typed, to: v })} />
        </>} />
    </>
  );
}
