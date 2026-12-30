// The launcher's module icons (RAD-176): flat, overlapping shapes in a few brand colours, drawn for RadCore. Decoration
// only: each tile is named by its text, so every icon is hidden from screen readers. Every app but Home has a drawing
// (module-icons.test.ts checks it): a new module adds its drawing beside its menu entry.
import type { ReactNode } from 'react';
import type { MessageKey } from '../../lib/i18n/index.ts';

const PURPLE = '#7c4ddb';
const TEAL = '#14b8a6';
const ORANGE = '#f97316';
const YELLOW = '#fbbf24';
const BLUE = '#3b82f6';
const PINK = '#ec4899';

const DRAWINGS: Readonly<Partial<Record<MessageKey, ReactNode>>> = {
  'nav.sales': (
    <>
      <path d="M8 10h20l12 14-14 16L8 26z" fill={PURPLE} />
      <circle cx="18" cy="20" r="4" fill="#fff" />
      <circle cx="32" cy="32" r="11" fill={TEAL} opacity=".85" />
    </>
  ),
  'nav.crm': (
    <>
      <circle cx="18" cy="18" r="9" fill={PINK} opacity=".9" />
      <circle cx="30" cy="18" r="9" fill={TEAL} opacity=".85" />
      <path d="M6 42c0-8 6-13 12-13s12 5 12 13z" fill={PURPLE} opacity=".9" />
      <path d="M20 42c0-8 5-13 11-13s11 5 11 13z" fill={YELLOW} opacity=".85" />
    </>
  ),
  'nav.purchases': (
    <>
      <rect x="4" y="12" width="26" height="20" rx="4" fill={ORANGE} />
      <path d="M26 18h9l9 9v8H26z" fill={TEAL} opacity=".85" />
      <circle cx="14" cy="37" r="5" fill={PURPLE} />
      <circle cx="35" cy="37" r="5" fill={PURPLE} />
    </>
  ),
  // A spanner over a scooter wheel.
  'nav.workshop': (
    <>
      <circle cx="19" cy="29" r="12" fill="none" stroke={TEAL} strokeWidth="7" />
      <circle cx="19" cy="29" r="5" fill={PURPLE} />
      <g transform="rotate(45 26 22)" fill={ORANGE}>
        <path d="M22 2.5V10h8V2.5a9 9 0 1 1-8 0z" />
        <rect x="22" y="16" width="8" height="28" rx="4" />
      </g>
    </>
  ),
  // One person beside an ID card, so it doesn't read as CRM's two people.
  'nav.hr': (
    <>
      <circle cx="15" cy="13" r="8" fill={PINK} />
      <path d="M3 40c0-10 5-16 12-16s12 6 12 16z" fill={PURPLE} />
      <rect x="20" y="19" width="25" height="23" rx="4" fill={BLUE} opacity=".9" />
      <rect x="24" y="25" width="8" height="10" rx="2" fill={YELLOW} />
      <rect x="35" y="26" width="6" height="3" rx="1.5" fill="#fff" />
      <rect x="35" y="32" width="6" height="3" rx="1.5" fill="#fff" />
    </>
  ),
  // A ticked checklist.
  'nav.tasks': (
    <>
      <rect x="8" y="8" width="32" height="36" rx="5" fill={TEAL} />
      <rect x="16" y="4" width="16" height="9" rx="4" fill={ORANGE} />
      <path d="M13 20l3 3 5-6M13 29l3 3 5-6M13 38l3 3 5-6" fill="none" stroke={PURPLE} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="25" y="19" width="11" height="3" rx="1.5" fill="#fff" />
      <rect x="25" y="28" width="11" height="3" rx="1.5" fill="#fff" />
      <rect x="25" y="37" width="11" height="3" rx="1.5" fill="#fff" />
    </>
  ),
  'nav.stock': (
    <>
      <rect x="6" y="26" width="18" height="16" rx="3" fill={YELLOW} />
      <rect x="24" y="26" width="18" height="16" rx="3" fill={TEAL} opacity=".85" />
      <rect x="15" y="9" width="18" height="18" rx="3" fill={PURPLE} opacity=".9" />
    </>
  ),
  'nav.accounts': (
    <>
      <rect x="8" y="6" width="28" height="36" rx="5" fill={BLUE} />
      <rect x="14" y="14" width="26" height="28" rx="5" fill={TEAL} opacity=".8" />
      <path d="M28 6h8v14l-4-3-4 3z" fill={PURPLE} />
      <rect x="19" y="27" width="14" height="3" rx="1.5" fill="#fff" />
      <rect x="19" y="33" width="10" height="3" rx="1.5" fill="#fff" />
    </>
  ),
  'nav.dashboard': (
    <>
      <rect x="6" y="24" width="9" height="16" rx="3" fill={TEAL} />
      <rect x="19" y="12" width="9" height="28" rx="3" fill={PURPLE} />
      <rect x="32" y="18" width="9" height="22" rx="3" fill={ORANGE} />
    </>
  ),
  'nav.masters': (
    <>
      <rect x="6" y="8" width="24" height="16" rx="4" fill={BLUE} opacity=".9" />
      <rect x="18" y="18" width="24" height="16" rx="4" fill={YELLOW} opacity=".9" />
      <rect x="10" y="28" width="24" height="12" rx="4" fill={PURPLE} opacity=".85" />
    </>
  ),
  'nav.admin': (
    <>
      <rect x="6" y="10" width="36" height="6" rx="3" fill={PURPLE} opacity=".35" />
      <rect x="6" y="22" width="36" height="6" rx="3" fill={TEAL} opacity=".35" />
      <rect x="6" y="34" width="36" height="6" rx="3" fill={ORANGE} opacity=".35" />
      <circle cx="30" cy="13" r="6" fill={PURPLE} />
      <circle cx="16" cy="25" r="6" fill={TEAL} />
      <circle cx="34" cy="37" r="6" fill={ORANGE} />
    </>
  ),
};

export function ModuleIcon({ label }: { label: MessageKey }) {
  const drawing = DRAWINGS[label];
  if (drawing === undefined) return null;
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 48 48" width="56" height="56">{drawing}</svg>;
}
