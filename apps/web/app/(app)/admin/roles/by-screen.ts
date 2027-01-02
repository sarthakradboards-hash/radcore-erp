// The permission editor's groups (RAD-83, Sarthak 14 Nov: screens follow permissions). Each screen is opened by its read
// key (the menu's own list, components/shell/nav.ts), so ticking that key is how a role gets the screen; the same
// resource's other keys (users:read opens People, users:write acts there) sit with it. Screens sharing a key are one
// group. Keys no screen opens yet (files, personal data) follow in the server's module groups.
import type { MessageKey } from '../../../../lib/i18n/index.ts';
import { NAV, type NavPage } from '../../../../components/shell/nav.ts';

export type Permission = { key: string; module: string; label: string };
export type Group = {
  /** The screens this group's view key opens, in menu order; empty for a module group. */
  screens: MessageKey[];
  /** The module's name, for a group of keys no screen opens. */
  module?: string;
  /** The key that opens the screens, first; then the rest. */
  permissions: Permission[];
};

const resource = (key: string) => key.slice(0, key.indexOf(':'));

export function byScreen(permissions: readonly Permission[], pages: readonly NavPage[] = NAV.flatMap((i) => i.pages)): Group[] {
  const groups: Group[] = [];
  const placed = new Set<string>();
  for (const page of pages) {
    if (page.perm === null) continue;
    const same = groups.find((g) => g.permissions[0]?.key === page.perm);
    if (same !== undefined) { same.screens.push(page.label); continue; }
    const view = permissions.find((p) => p.key === page.perm);
    if (view === undefined) continue;
    const rest = permissions.filter((p) => p.key !== view.key && resource(p.key) === resource(view.key) && !placed.has(p.key));
    for (const p of [view, ...rest]) placed.add(p.key);
    groups.push({ screens: [page.label], permissions: [view, ...rest] });
  }
  for (const p of permissions) {
    if (placed.has(p.key)) continue;
    const last = groups.at(-1);
    if (last?.module === p.module) last.permissions.push(p);
    else groups.push({ screens: [], module: p.module, permissions: [p] });
  }
  return groups;
}

/** The permission to name where a screen group has ticks and none of them opens a page: its `:read`, else its first. */
export function unopened(g: Group, ticked: ReadonlySet<string>, pages: readonly NavPage[] = NAV.flatMap((i) => i.pages)): Permission | undefined {
  const opens = (key: string) => pages.some((page) => page.perm === key);
  const on = g.permissions.filter((p) => ticked.has(p.key));
  const first = g.permissions[0];
  if (g.screens.length === 0 || first === undefined || on.length === 0 || on.some((p) => opens(p.key))) return undefined;
  return g.permissions.find((p) => p.key === `${resource(first.key)}:read` && opens(p.key)) ?? first;
}

/** Each group with what the search shows of it: all of it when a screen's name holds the words, else the permissions that do.
 * Only what is drawn: ticks are kept apart, so a hidden one is still counted and saved. */
export function searched(groups: readonly Group[], search: string, screens: (g: Group) => string): (Group & { listed: Permission[] })[] {
  const words = search.trim().toLowerCase();
  return groups.map((g) => ({ ...g, listed: words === '' || screens(g).toLowerCase().includes(words) ? g.permissions
    : g.permissions.filter((p) => p.label.toLowerCase().includes(words)) })).filter((g) => g.listed.length > 0);
}
