// The task board (RAD-193). Its routes check tasks:* on the server; the board reuses the CRM board's columns and cards.
import type { ReactNode } from 'react';
import '../admin/admin.css';
import '../../../components/ui/record/board.css';
import '../crm/crm.css';

export default function TasksLayout({ children }: { children: ReactNode }) {
  // A <div>: the shell already gives every signed-in screen its one <main>.
  return <div className="admin">{children}</div>;
}
