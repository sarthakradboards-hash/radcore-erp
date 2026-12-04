// The operations area (RAD-192): My work and the routines. Every route behind it checks its own permission on the server.
import type { ReactNode } from 'react';
import '../admin/admin.css';

export default function OpsLayout({ children }: { children: ReactNode }) {
  // A <div>: the shell (RAD-50) already gives every signed-in screen its one <main>.
  return <div className="admin">{children}</div>;
}
