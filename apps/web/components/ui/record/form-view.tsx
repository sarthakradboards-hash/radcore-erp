'use client';
// A document's page (RAD-221): the page head (title and status badge; the actions, the main one last, and the rare or risky ones
// under More), the status bar, then the sheet: links to related documents, fields in two columns, and tabs below. It lays out
// what the screen gives it and works nothing out.
import { Tabs } from 'radix-ui';
import type { ReactNode } from 'react';
import type { MenuItem } from '../dialog/menu.tsx';
import { PageHead } from '../page/page-head.tsx';
import { TabTitle } from '../table/table.tsx';
import './record.css';

export function FormView({ actions, more, badge, status, linked, title, fields, tabsLabel, tabs }: {
  actions: ReactNode; more?: readonly MenuItem[]; badge?: string; status: ReactNode; linked?: ReactNode; title: string; fields: ReactNode; tabsLabel: string;
  /** `keep`: stays mounted while another tab shows, so a half-filled form in it isn't lost. */
  tabs: readonly { key: string; label: string; content: ReactNode; keep?: true }[];
}) {
  return (
    <>
      <PageHead title={title} actions={actions} more={more} badge={badge === undefined ? undefined : <span className="kit-badge">{badge}</span>} />
      {status}
      <div className="record-sheet">
        {linked === undefined ? null : <div className="record-linked">{linked}</div>}
        <div className="record-fields">{fields}</div>
        {tabs.length === 0 ? null : <Tabs.Root defaultValue={tabs[0]?.key ?? ''}>
          <Tabs.List className="record-tabs" aria-label={tabsLabel} onFocus={(e) => e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })}>
            {tabs.map((x) => <Tabs.Trigger key={x.key} value={x.key}>{x.label}</Tabs.Trigger>)}
          </Tabs.List>
          {tabs.map((x) => <Tabs.Content key={x.key} value={x.key} forceMount={x.keep}><TabTitle.Provider value={x.label}>{x.content}</TabTitle.Provider></Tabs.Content>)}
        </Tabs.Root>}
      </div>
    </>
  );
}
