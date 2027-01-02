'use client';
// A row's or a page's actions (M1-43), or a set of pages to go to (the shell's menu at phone width, RAD-50): Radix,
// so arrow keys, Home, End, type-ahead and Escape work.
import Link from 'next/link';
import { DropdownMenu } from 'radix-ui';
import { Fragment, useRef, type ReactNode } from 'react';
import '../form/form.css'; // .kit-button
import './dialog.css';
import './style-nonce.ts';

/** An action, or a link to a page: a link stays a link (its href, opening in a new tab), with `current` for the page
 * the person is on. */
export type MenuItem = { label: string; /** A heading over the first of its items. */ group?: string }
  & ({ onSelect: () => void; disabled?: boolean; href?: never } | { href: string; current?: boolean });

/** `label` names the button, for example "Actions for INV-0042"; give it the row's name so each one differs. */
/** `icon` and `className` dress the button for a rail that shows icons only (RAD-208): the label is then for speech alone. */
export function Menu({ label, name, items, icon, className = 'kit-button', current }: { label: ReactNode; /** The spoken name, where `label` is shortened. */ name?: string;
  items: readonly MenuItem[]; icon?: ReactNode; className?: string; current?: boolean }) {
  // The chosen action runs once the menu has closed and handed focus back to its button. Run any sooner, and a
  // dialog it opens loses focus to that button, leaving keyboard users outside the dialog.
  const chosen = useRef<(() => void) | null>(null);
  return (
    // Not modal: a modal menu aria-hides a page that still has focusable controls (axe aria-hidden-focus).
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger className={className} aria-label={name} aria-current={current === true ? 'true' : undefined}>
        {icon === undefined ? label : <>{icon}<span className="visually-hidden">{label}</span></>}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="kit-menu" align="end" sideOffset={4}
          onCloseAutoFocus={() => { const run = chosen.current; chosen.current = null; run?.(); }}>
          {items.map((item, i) => (
            <Fragment key={item.label}>
              {item.group === undefined || item.group === items[i - 1]?.group ? null
                : <DropdownMenu.Label className="kit-menu-group">{item.group}</DropdownMenu.Label>}
              {item.href !== undefined ? (
            <DropdownMenu.Item className="kit-menu-item" asChild>
              <Link href={item.href} aria-current={item.current === true ? 'page' : undefined}>{item.label}</Link>
            </DropdownMenu.Item>
          ) : (
            <DropdownMenu.Item className="kit-menu-item" disabled={item.disabled ?? false}
              onSelect={() => { chosen.current = item.onSelect; }}>
              {item.label}
            </DropdownMenu.Item>
              )}
            </Fragment>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
