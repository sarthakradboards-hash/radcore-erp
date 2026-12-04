// The admin area (RAD-57): people, roles, permissions, sessions and the audit trail; and the masters (RAD-176), their
// menus in the shell's sidebar. Every route behind it checks its own permission on the server; the menu shows each by permission.
import type { ReactNode } from 'react';
import './admin.css';

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    // A <div>: the shell (RAD-50) already gives every signed-in screen its one <main>.
    <div className="admin">
      {children}
    </div>
  );
}
