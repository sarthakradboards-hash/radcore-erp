'use client';
// A list's saved views (RAD-220): the grouping and the screen's Show choice, kept in this browser. Never typed search
// text, which can be a customer's name. shortcut: per device; a server table when people ask for them everywhere.
import { useState } from 'react';
import { t } from '../../../lib/i18n/index.ts';
import { Menu } from '../dialog/menu.tsx';

export type Favourite = { group: string; view?: string; viewName?: string };

export function Favourites({ name, current, label, onApply }: {
  name: string; current: Favourite; label: (f: Favourite) => string; onApply: (f: Favourite) => void;
}) {
  const key = `radcore:fav:${name}`;
  const [, redraw] = useState(0);
  // Read on each draw: the list is only shown in the open menu, so the server's empty one never differs on screen.
  let saved: readonly Favourite[] = [];
  try { saved = JSON.parse(localStorage.getItem(key) ?? '[]') as Favourite[]; } catch { /* no storage, blocked or damaged: none */ }
  const keep = (next: readonly Favourite[]) => {
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* full or blocked: not saved */ }
    redraw((n) => n + 1);
  };
  return (
    <Menu label={t('kit.fav.menu')} items={[
      ...saved.map((f) => ({ label: label(f), onSelect: () => onApply(f) })),
      { label: t('kit.fav.save'), disabled: label(current) === '' || saved.some((f) => label(f) === label(current)), onSelect: () => keep([...saved, current]) },
      ...saved.map((f) => ({ label: t('kit.fav.clear', { name: label(f) }), onSelect: () => keep(saved.filter((x) => x !== f)) })),
    ]} />
  );
}
