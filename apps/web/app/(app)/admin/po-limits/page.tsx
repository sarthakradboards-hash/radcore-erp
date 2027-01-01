'use client';
// Purchase order limits (RAD-143 on RAD-136's contracts, ADR-008 §5): the largest PO total, with GST, each role may place
// without someone else's approval, and the default for roles without their own (0 until set, so every PO is approved:
// Sarthak, 22 Nov). Kept beside the discount limits, as Sarthak wants per-role limits there. purchasing:read sees them;
// purchasing:approve sets one, with a reason. A role's empty box removes its own, so it follows the default again.
import { ReadFailure } from '../../../../components/ui/page-state.tsx';
import { formatMoney } from '@radcore/lib-common';
import { listRoles } from '@radcore/lib-platform/contract';
import { listPurchaseOrderLimits, setPurchaseOrderLimit } from '@radcore/lib-purchasing/contract';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../../components/ui/dialog/dialog.tsx';
import { FormActions, FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { MESSAGES } from '../shared.tsx';

const limit = setPurchaseOrderLimit.input.shape;
const roleSchema = z.object({ maxTotal: z.string().trim().transform((s) => (s === '' ? null : s)).pipe(limit.maxTotal), reason: limit.reason });
const defaultSchema = z.object({ maxTotal: limit.maxTotal.unwrap(), reason: limit.reason });
const addSchema = z.object({ role: z.string().min(1, t('purchases.limits.pick')).pipe(limit.role.unwrap()), maxTotal: limit.maxTotal.unwrap(), reason: limit.reason });
const LIMIT_MESSAGES = { ...MESSAGES, unknown_role: t('purchases.limits.err.unknown_role') };

type Editing = { role: string | null; name: string; current: string };

export default function PurchaseOrderLimitsPage() {
  const { permissions } = useMe();
  const mayApprove = permissions.includes('purchasing:approve');
  const q = useApiQuery(listPurchaseOrderLimits, {});
  // Role names need roles:read; without it a role shows by its key, and only roles that have a limit can change.
  const roles = useApiQuery(listRoles, {}, { enabled: permissions.includes('roles:read') }).data?.roles ?? [];
  const set = useApiMutation(setPurchaseOrderLimit, { invalidates: [listPurchaseOrderLimits] });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [adding, setAdding] = useState(false);
  const nameOf = (key: string) => roles.find((r) => r.key === key)?.name ?? key;
  const l = q.data;

  if (q.error !== null) return <ReadFailure error={q.error} retry={q.refetch} />;
  if (l === undefined) return <p>{t('loading')}</p>;
  const unset = roles.filter((r) => !l.roles.some((x) => x.role === r.key));
  const rows: Editing[] = [
    { role: null, name: t('purchases.limits.default'), current: l.defaultMaxTotal },
    ...l.roles.map((r) => ({ role: r.role, name: nameOf(r.role), current: r.maxTotal })),
  ];
  const close = (open: boolean) => { if (!open) { setEditing(null); setAdding(false); } };

  return (
    <>
      <h1>{t('purchases.limits.title')}</h1>
      <p>{t('purchases.limits.intro')}</p>
      {mayApprove && unset.length > 0 ? (
        <div className="admin-toolbar">
          <button type="button" className="kit-button kit-button-primary" onClick={() => setAdding(true)}>{t('purchases.limits.add')}</button>
        </div>
      ) : null}
      <Table stack caption={t('purchases.limits.title')} rows={rows} rowKey={(r) => r.role ?? ''} columns={[
        { header: t('purchases.limits.role'), cell: (r) => r.name },
        { header: t('purchases.limits.max'), numeric: true, cell: (r) => formatMoney(r.current) },
        mayApprove && { header: t('admin.users.col.actions'), cell: (r) => (
          <>
            <button type="button" className="kit-button" onClick={() => setEditing(r)}
              aria-label={t('purchases.limits.changeFor', { name: r.name })}>{t('purchases.limits.change')}</button>
          </>
        ) },
      ]} />

      <Dialog open={editing !== null} onOpenChange={close} title={t('purchases.limits.change.title', { name: editing?.name ?? '' })}
        description={t(editing?.role === null ? 'purchases.limits.change.default' : 'purchases.limits.change.role')}>
        {editing === null ? null : (
          <Form schema={editing.role === null ? defaultSchema : roleSchema} saved={false} messages={LIMIT_MESSAGES}
            defaultValues={{ maxTotal: editing.current, reason: '' }}
            onSubmit={async ({ maxTotal, reason }) => {
              await set.submit({ role: editing.role, maxTotal, reason });
              setEditing(null);
              later(maxTotal === null ? t('purchases.limits.cleared', { name: editing.name })
                : t('purchases.limits.set', { name: editing.name, max: formatMoney(maxTotal) }));
            }}>
            <TextField name="maxTotal" label={t('purchases.limits.max')} autoComplete="off" inputMode="decimal"
              hint={t(editing.role === null ? 'purchases.limits.max.hint' : 'purchases.limits.max.roleHint')} />
            <TextAreaField name="reason" label={t('admin.reason')} />
            <FormActions cancel={t('admin.cancel')} submit={t('purchases.limits.save')} />
          </Form>
        )}
      </Dialog>

      <FormDialog open={adding} onOpenChange={close} title={t('purchases.limits.add')} description={t('purchases.limits.change.role')}
        schema={addSchema} defaultValues={{ role: '', maxTotal: '', reason: '' }} messages={LIMIT_MESSAGES} cancel={t('admin.cancel')}
        action={t('purchases.limits.save')} onSubmit={async (v) => {
          await set.submit(v);
          setAdding(false);
          later(t('purchases.limits.set', { name: nameOf(v.role), max: formatMoney(v.maxTotal) }));
        }}>
        <SelectField name="role" label={t('purchases.limits.role')} placeholder={t('purchases.limits.pick')}
          options={unset.map((r) => ({ value: r.key, label: r.name }))} />
        <TextField name="maxTotal" label={t('purchases.limits.max')} autoComplete="off" inputMode="decimal" hint={t('purchases.limits.max.roleHint')} />
        <TextAreaField name="reason" label={t('admin.reason')} />
      </FormDialog>
    </>
  );
}
