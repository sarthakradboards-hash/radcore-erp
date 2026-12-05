// Run at the start of each transaction (ADR-002 §3, §4): isolation and access mode, the principal and request for the
// audit triggers (ADR-005 §5), and the statement timeout, all transaction-local and bound.
import { sql } from 'drizzle-orm';
import type { RawTx } from './tx.ts';

export type RequestContext = {
  /** `user:<id>`, `system:<name>` or `link:<id>` (ADR-001 §6a). */
  principal: string;
  requestId: string;
  /** This transaction's statement timeout; without one, the connection's own stays. */
  statementTimeoutMs?: number | undefined;
  /** The process's own three timeouts (ADR-002 §4), set again here: a transaction-mode pooler drops a connection's startup
   * settings (RAD-175), and what a transaction sets for itself it keeps. */
  defaults?: { statementMs: number; lockMs: number; idleTxMs: number } | undefined;
};

/** A transaction's isolation and access mode: a write is read committed (schema.ts checks the contract's). */
export type TxStart = { readOnly: boolean; isolation: 'read committed' | 'repeatable read' };

export async function applyRequestContext(tx: RawTx, start: TxStart, c: RequestContext): Promise<void> {
  // Not in BEGIN: Drizzle 0.45.4 sends BEGIN outside its try/finally, so a refused BEGIN (a standby, 25006) would leak
  // its connection; a refusal here rolls back and releases it (RAD-97, the auditor on #206).
  await tx.execute(!start.readOnly ? sql`set transaction isolation level read committed, read write`
    : start.isolation === 'repeatable read' ? sql`set transaction isolation level repeatable read, read only`
      : sql`set transaction isolation level read committed, read only`);
  const text = (n: number | undefined) => (n === undefined ? null : String(n));
  const timeout = text(c.statementTimeoutMs);
  const d = c.defaults;
  await tx.execute(sql`select set_config('app.principal', ${c.principal}, true),
    set_config('app.request_id', ${c.requestId}, true),
    set_config('statement_timeout', coalesce(${timeout}::text, ${text(d?.statementMs)}::text, current_setting('statement_timeout')), true),
    set_config('lock_timeout', coalesce(${text(d?.lockMs)}::text, current_setting('lock_timeout')), true),
    set_config('idle_in_transaction_session_timeout', coalesce(${text(d?.idleTxMs)}::text, current_setting('idle_in_transaction_session_timeout')), true)`);
}
