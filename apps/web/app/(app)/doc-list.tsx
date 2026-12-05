'use client';
// A document list: heading, intro, the Show buttons, a New link for those who may write, and the paged table.
// The page keeps the `show` state and the useApiList call, so each contract's filter stays typed.
import Link from 'next/link';
import type { ReactNode } from 'react';
import { useMe } from '../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../components/ui/table/data-table.tsx';
import { ChoiceButtons } from './admin/shared.tsx';

export function DocList<T extends { id: string }, V extends string, S extends V>({ title, intro, children, label, show, onShow, all, statuses,
  name, more = [], tools, add, list, columns, empty }: {
  title: string; intro: string; children?: ReactNode; label: string;
  show: V | 'all'; onShow: (show: V | 'all') => void; all: string; statuses: readonly S[]; name: (s: S) => string;
  more?: readonly { value: V; label: string }[]; tools?: ReactNode;
  add?: { may: string; href: string; label: string }; list: Parameters<typeof DataTable<T>>[0]['list'];
  columns: readonly Column<T>[]; empty: string;
}) {
  const { permissions } = useMe();
  return (
    <>
      <h1>{title}</h1>
      <p>{intro}</p>
      {children}
      <div className="admin-toolbar">
        <ChoiceButtons<V | 'all'> label={label} value={show} onChange={onShow}
          options={[{ value: 'all', label: all }, ...statuses.map((s) => ({ value: s, label: name(s) })), ...more]} />
        {tools}
        {add !== undefined && permissions.includes(add.may)
          ? <Link className="kit-button kit-button-primary" href={add.href}>{add.label}</Link> : null}
      </div>
      <DataTable caption={title} columns={columns} rowKey={(r) => r.id} list={list} empty={empty} />
    </>
  );
}
