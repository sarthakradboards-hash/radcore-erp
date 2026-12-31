'use client';
// A document's page (RAD-221): the header (actions left, status bar right), the buttons to linked documents, then the
// sheet: the title, its fields in two columns, and tabs below. It lays out what the screen gives it and works nothing out.
import { Tabs } from 'radix-ui';
import type { ReactNode } from 'react';
import { TabTitle } from '../table/table.tsx';
import './record.css';

export function FormView({ actions, status, linked, title, fields, tabsLabel, tabs }: {
  actions: ReactNode; status: ReactNode; linked?: ReactNode; title: string; fields: ReactNode; tabsLabel: string;
  tabs: readonly { key: string; label: string; content: ReactNode }[];
}) {
  return (
    <>
      <div className="record-header">
        <div className="kit-actions">{actions}</div>
        {status}
      </div>
      <div className="record-sheet">
        {linked === undefined ? null : <div className="record-linked">{linked}</div>}
        <h1>{title}</h1>
        <div className="record-fields">{fields}</div>
        <Tabs.Root defaultValue={tabs[0]?.key ?? ''}>
          <Tabs.List className="record-tabs" aria-label={tabsLabel}>
            {tabs.map((x) => <Tabs.Trigger key={x.key} value={x.key}>{x.label}</Tabs.Trigger>)}
          </Tabs.List>
          {tabs.map((x) => <Tabs.Content key={x.key} value={x.key}><TabTitle.Provider value={x.label}>{x.content}</TabTitle.Provider></Tabs.Content>)}
        </Tabs.Root>
      </div>
    </>
  );
}
