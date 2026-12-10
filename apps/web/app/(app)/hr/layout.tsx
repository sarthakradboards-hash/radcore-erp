// The HR area (RAD-212): its screens use the admin area's facts, toolbar and notice styles.
import type { ReactNode } from 'react';
import '../admin/admin.css';

export default function HrLayout({ children }: { children: ReactNode }) {
  // A <div>: the shell already gives every signed-in screen its one <main>.
  return <div className="admin">{children}</div>;
}
