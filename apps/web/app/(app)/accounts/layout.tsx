// The accounts area (RAD-100): the books, reports and payments, and the GST pages (RAD-176), each area with its own
// sub-menu. Every route behind it checks its own permission on the server; the shell's menu shows each area by permission.
import type { ReactNode } from 'react';
import { AreaNav } from '../admin/shared.tsx';

export default function AccountsLayout({ children }: { children: ReactNode }) {
  return (
    // A <div>: the shell (RAD-50) already gives every signed-in screen its one <main>.
    <div className="admin">
      <AreaNav />
      {children}
    </div>
  );
}
