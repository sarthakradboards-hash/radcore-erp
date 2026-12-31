'use client';
// One payslip as its person sees it: their own figures and the net, nothing of the employer's side. The page is read once
// (a refetch would log another opening); the screen shows what it is given and works nothing out.
import { dec, formatMoney } from '@radcore/lib-common';
import { viewPayslipLink } from '@radcore/lib-payroll/contract';
import { useLinkToken } from '../../../../components/auth/link-token.ts';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { monthText } from '../../../../lib/month.ts';
import '../invoice/invoice.css';

const EARN = ['basic', 'hra', 'otherAllowances', 'adjustment'] as const;
const TAKEN = ['tds', 'advanceRecovered', 'pfEmployee', 'esicEmployee', 'pt', 'lwfEmployee'] as const;

export function PayslipView() {
  const token = useLinkToken();
  const q = useApiQuery(viewPayslipLink, { token: token ?? '' }, { enabled: typeof token === 'string', staleTime: Infinity });
  if (token === undefined || (token !== null && q.data === undefined && q.error === null)) return <><h1>{t('hr.slip.public.title')}</h1><p role="status">{t('hr.slip.public.loading')}</p></>;
  if (token === null || q.error !== null || q.data === undefined) return <><h1>{t('hr.slip.public.title')}</h1><p role="alert">{t('hr.slip.public.bad')}</p></>;
  const v = q.data;
  const row = (k: (typeof EARN)[number] | (typeof TAKEN)[number]) => (dec(v[k]).isZero() ? null
    : <div key={k} className="public-invoice-total"><dt>{t(`hr.slip.item.${k}` as MessageKey)}</dt><dd>{formatMoney(v[k])}</dd></div>);
  return (
    <>
      <h1>{t('hr.slip.public.heading', { month: monthText(v.month) })}</h1>
      <p>{v.company === null ? '' : `${v.company}. `}{t('hr.slip.public.for', { name: v.name, code: v.code, days: v.paidDays })}</p>
      <h2>{t('hr.slip.earnings')}</h2>
      <dl className="public-invoice-facts">{EARN.map(row)}</dl>
      {/* With nothing taken, a bare heading would make the net pay below it read as a deduction. */}
      {TAKEN.every((k) => dec(v[k]).isZero()) ? null : (
        <>
          <h2>{t('hr.slip.deductions')}</h2>
          <dl className="public-invoice-facts">{TAKEN.map(row)}</dl>
        </>
      )}
      <dl className="public-invoice-facts"><div className="public-invoice-total"><dt>{t('hr.slip.net')}</dt><dd>{formatMoney(v.net)}</dd></div></dl>
      <p className="public-invoice-print"><button type="button" className="kit-button" onClick={() => window.print()}>{t('sales.public.print')}</button></p>
    </>
  );
}
