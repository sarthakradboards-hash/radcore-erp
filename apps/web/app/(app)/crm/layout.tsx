// The CRM area (RAD-122): leads and the pipeline. Every route behind it checks its own permission on the server
// (leads:*); the shell's menu shows the area by permission.
import type { ReactNode } from 'react';
import '../admin/admin.css';
import './crm.css';

export default function CrmLayout({ children }: { children: ReactNode }) {
  return (
    // A <div>: the shell (RAD-50) already gives every signed-in screen its one <main>.
    <div className="admin">
      {children}
    </div>
  );
}
