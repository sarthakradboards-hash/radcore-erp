'use client';
// A paid month's payslip emails (RAD-238, ADR-014 §9): pay:read's, since it names people paid (D-20). Each person is sent, waiting
// or without an address (HR adds one, then it is sent again). A second click while one is queued is refused by the server.
import { confirmPayslip, payslipAddress, payslipEmailCounts, payslipEmails, resendPayslip } from '@radcore/lib-payroll/contract';
import Link from 'next/link';
import type { z } from 'zod';
import { ApiError } from '../../../../lib/api-client.ts';
import { announce } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useEffect, useRef, useState } from 'react';
import { failure } from '../shared.ts';
import { monthText } from '../../../../lib/month.ts';

type Row = z.output<typeof payslipEmails.output>['items'][number];
// Each refusal in words that say what to do (the shared HR messages don't know these).
const REFUSALS: Partial<Record<string, string>> = { has_sign_in: t('hr.mail.err.has_sign_in'), address_changed: t('hr.mail.err.address_changed'), address_not_confirmed: t('hr.mail.err.address_not_confirmed'), no_email: t('hr.mail.err.no_email'), emailed_recently: t('hr.mail.err.emailed_recently'), wrong_status: t('hr.mail.err.wrong_status') };
const refusal = (e: unknown) => (e instanceof ApiError ? REFUSALS[e.code] : undefined) ?? failure(e);

/** Names and the resend are pay:read's; payroll:pay alone sees the counts (D-20). */
export function PayslipEmails({ id, month }: { id: string; month: string }) {
  return useMe().permissions.includes('pay:read') ? <Names id={id} month={month} /> : <Counts id={id} month={month} />;
}

function Counts({ id, month }: { id: string; month: string }) {
  const q = useApiQuery(payslipEmailCounts, { id });
  return (
    <section aria-labelledby="mail-title">
      <h2 id="mail-title">{t('hr.mail.title', { month: monthText(month) })}</h2>
      {q.error === null ? null : <p role="alert" className="kit-form-alert">{failure(q.error)}</p>}
      {q.data === undefined ? null : <p role="status">{t('hr.mail.counts', { sent: String(q.data.sent), waiting: String(q.data.waiting), none: String(q.data.noAddress), failed: String(q.data.notSent) })}</p>}
    </section>
  );
}

function Names({ id, month }: { id: string; month: string }) {
  const mayEdit = useMe().permissions.includes('employees:write');
  // HR sets the address, so admin or owner confirms it (D-109).
  const mayConfirm = useMe().permissions.includes('payroll:approve');
  const q = useApiQuery(payslipEmails, { id });
  const resend = useApiMutation(resendPayslip, { invalidates: [payslipEmails] });
  const [problem, setProblem] = useState('');
  const [reviewing, setReviewing] = useState<Row | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const send = (r: Row) => {
    setProblem('');
    return resend.submit({ id: r.id }).then(() => announce(t('hr.mail.sentTo', { name: r.name })), (e: unknown) => setProblem(refusal(e)));
  };
  const columns: Column<Row>[] = [
    { id: 'who', header: t('hr.mail.col.who'), cell: (r) => `${r.name} (${r.code})` },
    { id: 'state', header: t('hr.mail.col.state'), cell: (r) => t(`hr.mail.${r.state}` as MessageKey) },
    { id: 'act', header: '', cell: (r) => (
      <>
        {r.state === 'no_address' && !mayEdit ? <>{t('hr.mail.askHr')}{' '}</> : null}
        {r.state === 'no_address' && mayEdit ? <><Link href={`/hr/employees/${r.employeeId}`} aria-label={t('hr.mail.addEmail', { name: r.name })}>{t('hr.mail.addEmailShort')}</Link>{' '}</> : null}
        {r.state === 'unconfirmed' && !mayConfirm ? <>{t('hr.mail.confirmedBy')}</> : r.state === 'unconfirmed' ? <button type="button" className="kit-button" aria-label={t('hr.mail.reviewFor', { name: r.name })} onClick={(e) => { opener.current = e.currentTarget; setReviewing(r); }}>{t('hr.mail.review')}</button> : <button type="button" className="kit-button" aria-disabled={resend.isPending} aria-label={t(r.state === 'not_sent' ? 'hr.mail.sendFirstFor' : 'hr.mail.sendFor', { name: r.name })} onClick={() => { if (!resend.isPending) void send(r); }}>{t(r.state === 'not_sent' ? 'hr.mail.sendFirst' : 'hr.mail.send')}</button>}
      </>
    ) },
  ];
  const without = q.data?.items.filter((r) => r.state === 'no_address') ?? [];
  const noAccount = q.data?.items.some((r) => r.state === 'no_mail_account') === true;
  return (
    <section aria-labelledby="mail-title">
      <h2 id="mail-title" tabIndex={-1} ref={heading}>{t('hr.mail.title', { month: monthText(month) })}</h2>
      {q.error === null ? null : <p role="alert" className="kit-form-alert">{failure(q.error)}</p>}
      {without.length === 0 ? null : <p role="status">{t('hr.mail.noAddress', { who: without.map((r) => `${r.name} (${r.code})`).join(', ') })}</p>}
      {noAccount ? <p role="status">{t('hr.mail.noAccount')}</p> : null}
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      <DataTable caption={t('hr.mail.title', { month: monthText(month) })} columns={columns} rowKey={(r) => r.id} empty={t('hr.mail.none')} list={wholeList(q, (x) => x.items)} />
      {reviewing === null ? null : <Confirm key={reviewing.employeeId} row={reviewing} onDone={(confirmed) => {
        setReviewing(null);
        // Closed: back to the button that opened it. Confirmed: that row moves on and the button goes, so to the status heading.
        setTimeout(() => (!confirmed && opener.current?.isConnected === true ? opener.current : heading.current)?.focus(), 0);
      }} />}
    </section>
  );
}

/** The address on file, whole (pay:read sees it; the server logs the look), and one button that confirms exactly that address. */
function Confirm({ row, onDone }: { row: Row; onDone: (confirmed: boolean) => void }) {
  const q = useApiQuery(payslipAddress, { id: row.employeeId });
  const confirm = useApiMutation(confirmPayslip, { invalidates: [payslipEmails, payslipAddress] });
  const [problem, setProblem] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, []);
  const address = typeof q.data?.address === 'string' ? q.data.address : null;
  return (
    <section aria-labelledby="confirm-title">
      <h3 id="confirm-title" tabIndex={-1} ref={title}>{t('hr.mail.confirmTitle', { name: row.name })}</h3>
      {q.error === null ? null : <p role="alert" className="kit-form-alert">{failure(q.error)}</p>}
      {address === null ? null : <p>{t('hr.mail.onFile', { address })}</p>}
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {address === null ? null : <button type="button" className="kit-button" aria-disabled={confirm.isPending} aria-label={t('hr.mail.confirmFor', { name: row.name })} onClick={() => {
        if (confirm.isPending) return;
        setProblem('');
        void confirm.submit({ id: row.employeeId, address }).then(() => { announce(t('hr.mail.confirmed', { name: row.name })); onDone(true); }, (e: unknown) => {
          // Changed since it was shown: fetch it again, so the new address is the one on screen, and say it needs checking.
          if (e instanceof ApiError && e.code === 'address_changed') void q.refetch();
          setProblem(refusal(e));
        });
      }}>{t('hr.mail.confirmBtn')}</button>}{' '}
      <button type="button" className="kit-button" onClick={() => onDone(false)}>{t('hr.mail.close')}</button>
    </section>
  );
}
