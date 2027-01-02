'use client';
// Payroll (RAD-216, ADR-014 §6): prepare a month, look at each person's pay, enter TDS and adjustments, and reopen an
// approved month. Approving is on Pay approvals; paying is on Payroll payments. Everything here is pay:write's.
import { addDays, dec, formatMoney, indiaDate, isMasked, type Masked } from '@radcore/lib-common';
import { getPayrollMonth, listPayrollMonths, payMonthAsOwner, prepareFinal, prepareMonth, reopenMonth } from '@radcore/lib-payroll/contract';
import { listMoneyAccounts } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { Fragment, useState } from 'react';
import { z } from 'zod';
import { Pii } from '../../../../components/ui/masked.tsx';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { ReasonDialog } from '../../../../components/ui/dialog/reason-dialog.tsx';
import { TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import '../../../../components/ui/form/form.css';
import { useMonthHint, useReady } from '../../../../components/ui/form/month-hint.ts';
import { announce, later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';
import { ApiError } from '../../../../lib/api-client.ts';
import { failure, HR_MESSAGES } from '../shared.ts';
import { PayDialog } from '../pay-dialog.tsx';
import { BankList } from './bank-list.tsx';
import { Gates } from './gates.tsx';
import { PayslipEmails } from './payslip-emails.tsx';
import { monthText } from '../../../../lib/month.ts';

type Month = z.output<typeof listPayrollMonths.output>['items'][number];
type Slip = z.output<typeof getPayrollMonth.output>['payslips'][number];
const figureText = (v: string | Masked) => (isMasked(v) ? '0' : v); // only once basic is shown, and hra, other follow it
type Fig = 'pfEmployee' | 'esicEmployee' | 'pt' | 'lwfEmployee' | 'pfEpf' | 'pfEps' | 'pfEdli' | 'pfAdmin' | 'esicEmployer' | 'lwfEmployer';
const sum = (s: Record<Fig, string | Masked>, keys: readonly Fig[]) => keys.reduce((t0, k) => t0.plus(figureText(s[k])), dec('0'));
const figure = (v: string | Masked) => (isMasked(v) ? <Pii value={v} /> : formatMoney(v));
const amount = z.string().trim().regex(/^-?[0-9]+(\.[0-9]{1,2})?$/, t('hr.pr.err.amount'));
const schema = z.object({ tds: amount.refine((s) => !s.startsWith('-'), t('hr.pr.err.amount')), adjustment: amount, reason: z.string().trim().max(300) });

export default function PayrollPage() {
  const may = useMe().permissions;
  const months = useApiQuery(listPayrollMonths, {});
  const [open, setOpen] = useState<string | null>(null);
  const detail = useApiQuery(getPayrollMonth, { id: open ?? '' }, { enabled: open !== null });
  const prepare = useApiMutation(prepareMonth, { invalidates: [listPayrollMonths, getPayrollMonth] });
  const prepareLeaver = useApiMutation(prepareFinal, { invalidates: [listPayrollMonths, getPayrollMonth] });
  const reopen = useApiMutation(reopenMonth, { invalidates: [listPayrollMonths, getPayrollMonth] });
  const [month, setMonth] = useState(() => addDays(`${indiaDate(new Date()).slice(0, 7)}-01`, -1).slice(0, 7)); // last month
  const hint = useMonthHint(t('hr.att.monthHint'));
  const ready = useReady();
  // Where the box is plain text, a wrong month is said here rather than sent (RAD-277).
  const wrong = month !== '' && !prepareMonth.input.shape.month.safeParse(month).success;
  // A month box holding half a month reads as empty and may send no change: ask the box itself.
  const [half, setHalf] = useState(false);
  const missing = half ? 'kit.form.partialMonth' : wrong ? 'kit.form.wrongMonth' : null;
  const [problem, setProblem] = useState('');
  const [left, setLeft] = useState<{ lead: string; who: readonly { employeeId: string; name: string }[] } | null>(null);
  const [editing, setEditing] = useState<Slip | null>(null);
  const [bank, setBank] = useState<string | null>(null);
  const [mail, setMail] = useState<Month | null>(null);
  const [reopening, setReopening] = useState<string | null>(null);
  const run = (m: string, inputs: z.input<typeof prepareMonth.input>['inputs']) => {
    setProblem('');
    setLeft(null);
    return prepare.submit({ month: m, inputs }).then((r) => {
      setOpen(r.id);
      const none = r.without.length === 1 ? t('hr.pr.noSalaryOne') : t('hr.pr.noSalary', { n: String(r.without.length) });
      const made = r.id === null ? t('hr.pr.nobody', { month: monthText(m) }) : t('hr.pr.prepared');
      announce(r.without.length === 0 ? made : `${made} ${none}.`);
      if (r.without.length > 0) setLeft({ lead: r.id === null ? `${made} ${none}` : none, who: r.without });
      else if (r.id === null) setProblem(made);
    }, (e: unknown) => setProblem(failure(e)));
  };
  // Preparing reads pay and writes it: anyone short of either isn't offered it.
  const mayPrepare = may.includes('pay:read') && may.includes('pay:write');
  // The Owner's own way to pay a very small month (RAD-278): the server says which months.
  const [paying, setPaying] = useState<Month | null>(null);
  const ownerPays = months.data?.items.some((m) => m.ownerMayPay) === true;
  const money = useApiQuery(listMoneyAccounts, {}, { enabled: ownerPays });
  const payOwn = useApiMutation(payMonthAsOwner, { invalidates: [listPayrollMonths, getPayrollMonth] });
  const columns: Column<Month>[] = [
    { id: 'month', header: t('hr.pr.col.month'), cell: (m) => (m.who === null ? monthText(m.month) : `${monthText(m.month)}: ${t('hr.pr.final', { who: m.who })}`) },
    { id: 'status', header: t('hr.pr.col.status'), cell: (m) => (m.waits ? t('hr.pr.waits') : t(`hr.pr.status.${m.status}` as MessageKey)) },
    { id: 'count', header: t('hr.pr.col.people'), cell: (m) => m.count },
    { id: 'total', header: t('hr.pr.col.total'), cell: (m) => (m.total === null ? '—' : formatMoney(m.total)) },
    { id: 'act', header: '', cell: (m) => (
      <>
        <button type="button" className="kit-button" aria-label={t('hr.pr.openFor', { month: monthText(m.month) })} onClick={() => setOpen(m.id)}>{t('hr.pr.open')}</button>{' '}
        {m.status !== 'open' && may.includes('pay:read') ? <><button type="button" className="kit-button" aria-label={t('hr.bank.openFor', { month: monthText(m.month) })} onClick={() => setBank(m.id)}>{t('hr.bank.open')}</button>{' '}</> : null}
        {m.status === 'paid' && (may.includes('pay:read') || may.includes('payroll:pay')) ? <><button type="button" className="kit-button" aria-label={t('hr.mail.openFor', { month: monthText(m.month) })} onClick={() => setMail(m)}>{t('hr.mail.open')}</button>{' '}</> : null}
        {m.ownerMayPay ? <><button type="button" className="kit-button" aria-label={t('hr.pp.payBtn', { month: monthText(m.month) })} onClick={() => setPaying(m)}>{t('hr.pp.pay')}</button>{' '}</> : null}
        {m.status === 'approved' && may.includes('payroll:approve') ? <button type="button" className="kit-button" aria-label={t('hr.pr.reopenFor', { month: monthText(m.month) })} onClick={() => setReopening(m.id)}>{t('hr.pr.reopen')}</button> : null}
      </>
    ) },
  ];
  const slips: Column<Slip>[] = [
    { id: 'who', header: t('hr.pr.col.who'), cell: (s) => `${s.name} (${s.code})` },
    { id: 'days', header: t('hr.pr.col.days'), cell: (s) => (isMasked(s.paidDays) ? <Pii value={s.paidDays} /> : s.paidDays) },
    { id: 'earned', header: t('hr.pr.col.earned'), cell: (s) => (isMasked(s.basic) ? <Pii value={s.basic} /> : formatMoney(dec(s.basic).plus(figureText(s.hra)).plus(figureText(s.otherAllowances)))) },
    { id: 'adj', header: t('hr.pr.col.adjustment'), cell: (s) => figure(s.adjustment) },
    { id: 'enc', header: t('hr.pr.col.encashment'), cell: (s) => figure(s.encashment) },
    { id: 'tds', header: t('hr.pr.col.tds'), cell: (s) => figure(s.tds) },
    { id: 'adv', header: t('hr.pr.col.advance'), cell: (s) => figure(s.advanceRecovered) },
    { id: 'ded', header: t('hr.pr.col.statutory'), cell: (s) => (isMasked(s.pfEmployee) ? <Pii value={s.pfEmployee} /> : formatMoney(sum(s, ['pfEmployee', 'esicEmployee', 'pt', 'lwfEmployee']))) },
    { id: 'er', header: t('hr.pr.col.employer'), cell: (s) => (isMasked(s.pfEpf) ? <Pii value={s.pfEpf} /> : formatMoney(sum(s, ['pfEpf', 'pfEps', 'pfEdli', 'pfAdmin', 'esicEmployer', 'lwfEmployer']))) },
    { id: 'net', header: t('hr.pr.col.net'), cell: (s) => (isMasked(s.net) || !dec(s.net).eq('0') ? figure(s.net) : <>{figure(s.net)}
      <div className="kit-field-hint">{s.paidDays === '0' ? t('hr.pr.zero.noDays', { month: monthText(detail.data?.month ?? '') }) : t('hr.pr.zero.taken')}</div></>) },
    ...(mayPrepare && detail.data?.status === 'open' && !isMasked(detail.data.payslips[0]?.tds ?? '0') ? [{ id: 'edit', header: '', cell: (s: Slip) => (
      <button type="button" className="kit-button" aria-label={t('hr.pr.editBtn', { name: s.name })} onClick={() => setEditing(s)}>{t('hr.pr.edit')}</button>
    ) }] : []),
  ];
  return (
    <>
      <h1>{t('hr.pr.title')}</h1>
      <p>{t('hr.pr.intro')} {may.includes('payroll:approve') ? <Link href="/hr/pay-approvals">{t('hr.pr.toApprove')}</Link> : null}</p>
      <Gates month={month} />
      {!mayPrepare ? null : <form className="kit-form" onSubmit={(e) => { e.preventDefault(); void run(month, undefined); }}>
        <label>{t('hr.pr.month')} <input type="month" disabled={!ready} value={month} placeholder={t('hr.att.monthHint')} aria-invalid={missing !== null}
          onKeyUp={(e) => setHalf(e.currentTarget.validity.badInput)} onBlur={(e) => setHalf(e.currentTarget.validity.badInput)}
          aria-describedby={[missing === null ? '' : 'pr-month-error', hint === undefined ? '' : 'pr-month-hint'].join(' ').trim() || undefined} 
          onChange={(e) => { setMonth(e.target.value); setHalf(e.target.validity.badInput); }} /></label>
        {hint === undefined ? null : <span id="pr-month-hint">{hint}</span>}{' '}
        <div className="kit-actions"><button type="submit" className="kit-button kit-button-primary" disabled={!ready || month === '' || wrong || prepare.isPending}>{t('hr.pr.prepare')}</button></div>
      </form>}
      {missing === null ? null : <p id="pr-month-error" role="status" className="kit-field-error">{t(missing)}</p>}
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {left === null ? null : (
        <p role="alert" className="kit-form-alert">{left.lead}: {left.who.map((w, i) => (
          <Fragment key={w.employeeId}>{i === 0 ? null : ', '}<Link href={`/hr/employees/${w.employeeId}`}>{w.name}</Link></Fragment>))}</p>
      )}
      {months.error instanceof ApiError && months.error.status === 403
        ? <p role="status">{t('hr.pr.noAccess')}</p>
        : <DataTable caption={t('hr.pr.months')} columns={columns} rowKey={(m) => m.id} empty={t('hr.pr.none')} list={wholeList(months, (d) => d.items)} />}
      {open !== null && detail.error !== null ? <p role="alert" className="kit-form-alert">{detail.error instanceof ApiError && detail.error.code === 'pay_read_needed' ? t('hr.pr.needRead') : failure(detail.error)}</p> : null}
      {open === null || detail.error !== null ? null : (
        <section aria-labelledby="pr-detail">
          <h2 id="pr-detail">{t('hr.pr.slips', { month: monthText(detail.data?.month ?? '') })}</h2>
          <DataTable caption={t('hr.pr.slips', { month: monthText(detail.data?.month ?? '') })} columns={slips} rowKey={(s) => s.id} empty={t('hr.pr.noSlips')} list={wholeList(detail, (d) => d.payslips)} />
          {detail.data === undefined || detail.data.payslips.length === 0 || isMasked(detail.data.payslips[0]?.pfEmployee ?? '0') ? null : (
            <dl className="admin-facts" aria-label={t('hr.pr.summary', { month: monthText(detail.data.month) })}>
              {([['pf', ['pfEmployee', 'pfEpf', 'pfEps', 'pfEdli', 'pfAdmin']], ['esic', ['esicEmployee', 'esicEmployer']], ['pt', ['pt']], ['lwf', ['lwfEmployee', 'lwfEmployer']]] as const).map(([k, keys]) => (
                <Fragment key={k}><dt>{t(`hr.pr.sum.${k}` as MessageKey)}</dt><dd>{formatMoney(detail.data.payslips.reduce((n, p) => n.plus(sum(p, keys)), dec('0')))}</dd></Fragment>))}
            </dl>)}
          {detail.data?.kind !== 'final' ? null : <>
            {detail.data.settlement === null || dec(detail.data.settlement.advanceLeft).eq('0') ? null : <p>{t('hr.exit.owed', { n: formatMoney(detail.data.settlement.advanceLeft) })}</p>}
            {detail.data.settlement === null || dec(detail.data.settlement.overpaidDays).eq('0') ? null : <p>{t('hr.exit.overpaid', { days: detail.data.settlement.overpaidDays })}</p>}
            <p>{t('hr.exit.gratuity')}</p>
          </>}
        </section>
      )}
      {!ownerPays ? null : money.error !== null ? <p role="alert" className="kit-form-alert">{t('hr.pp.accountsFailed')}</p>
        : money.data !== undefined && money.data.items.length === 0 ? <p>{t('hr.pp.noAccounts')} <Link href="/accounts/chart">{t('hr.pp.noAccountsLink')}</Link></p> : null}
      <PayDialog month={paying} accounts={money.data?.items ?? []} onClose={() => setPaying(null)} pay={payOwn.submit} />
      {bank === null ? null : <BankList id={bank} />}
      {mail === null ? null : <PayslipEmails id={mail.id} month={mail.month} />}
      <FormDialog key={editing?.id ?? ''} open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }} title={t('hr.pr.editFor', { name: editing?.name ?? '' })}
        schema={schema} defaultValues={{ tds: figureText(editing?.tds ?? '0'), adjustment: figureText(editing?.adjustment ?? '0'), reason: figureText(editing?.adjustmentReason ?? '') }}
        messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.pr.save')}
        onSubmit={async (v) => {
          const employeeId = editing?.employeeId ?? '';
          if (detail.data?.kind === 'final') await prepareLeaver.submit({ employeeId, tds: v.tds, adjustment: v.adjustment, reason: v.reason });
          else await prepare.submit({ month: detail.data?.month ?? '', inputs: [{ employeeId, tds: v.tds, adjustment: v.adjustment, reason: v.reason }] });
          setEditing(null);
          later(t('hr.pr.saved'));
        }}>
        <TextField name="tds" label={t('hr.pr.col.tds')} inputMode="decimal" autoComplete="off" />
        <TextField name="adjustment" label={t('hr.pr.col.adjustment')} inputMode="decimal" autoComplete="off" hint={t('hr.pr.adjustmentHint')} />
        <TextAreaField name="reason" label={t('hr.pr.reason')} />
      </FormDialog>
      <ReasonDialog open={reopening !== null} onOpenChange={(o) => { if (!o) setReopening(null); }} title={t('hr.pr.reopen')} description={t('hr.pr.reopenIntro')}
        action={t('hr.pr.reopen')} done={t('hr.pr.reopened')} messages={HR_MESSAGES}
        onConfirm={async (reason) => { await reopen.submit({ id: reopening ?? '', reason }); setReopening(null); }} />
    </>
  );
}
