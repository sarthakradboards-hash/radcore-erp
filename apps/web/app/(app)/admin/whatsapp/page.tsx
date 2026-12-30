'use client';
// WhatsApp templates and messages (RAD-202, integrations:manage): the templates the system may send (their approval comes from
// WhatsApp), a test send, and the messages it has sent with their status. A message whose outcome is unknown is sent again
// or marked sent by a person, never assumed not sent (RC-184).
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import {
  createMessageTemplate, listMessages, listMessageTemplates, markMessageSent, sendMessageAgain, sendTestMessage, syncMessageTemplates,
  updateMessageTemplate,
} from '@radcore/lib-platform/contract';
import { formatMoment } from '@radcore/lib-common';
import { useRef, useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../components/ui/dialog/form-dialog.tsx';
import { ConfirmDialog } from '../shared.tsx';
import { wholeList } from '../workshop/shared.ts';
import { Menu } from '../../../../components/ui/dialog/menu.tsx';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { readFailure } from '../../../../lib/api/read-failure.ts';
import { t } from '../../../../lib/i18n/index.ts';

const CODES = ['template_taken', 'unknown_template', 'template_not_approved', 'wrong_params', 'opted_out', 'daily_limit', 'not_unknown'] as const;
const MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`whatsapp.err.${c}`)]));
type Template = z.output<typeof listMessageTemplates.output>['templates'][number];
type Message = z.output<typeof listMessages.output>['messages'][number];

const params = z.string().trim().regex(/^(10|\d)$/, t('whatsapp.params.bad')).transform(Number);
const templateSchema = z.object({ name: createMessageTemplate.input.shape.name, language: createMessageTemplate.input.shape.language, params });
const editSchema = z.object({ params });
const testSchema = z.object({
  templateId: z.string().min(1, t('whatsapp.test.template')),
  phone: sendTestMessage.input.shape.phone,
  params: z.string().transform((s) => s.split('\n').map((l) => l.trim()).filter((l) => l !== ''))
    .pipe(z.array(z.string().max(200, t('whatsapp.test.params.bad'))).max(10, t('whatsapp.test.params.bad'))),
});

export default function WhatsappPage() {
  const { permissions } = useMe();
  const may = permissions.includes('integrations:manage');
  const templates = useApiQuery(listMessageTemplates, {}, { enabled: may });
  // The messages move on their own (the job, then WhatsApp's receipts), so the list is read again every few seconds.
  const messages = useApiQuery(listMessages, {}, { enabled: may, refetchInterval: 5000 });
  const refresh = { invalidates: [listMessageTemplates, listMessages] };
  const add = useApiMutation(createMessageTemplate, refresh);
  const edit = useApiMutation(updateMessageTemplate, refresh);
  const sync = useApiMutation(syncMessageTemplates, refresh);
  const test = useApiMutation(sendTestMessage, refresh);
  const again = useApiMutation(sendMessageAgain, refresh);
  const sent = useApiMutation(markMessageSent, refresh);
  const [template, setTemplate] = useState<Template | 'new' | null>(null);
  const [testing, setTesting] = useState(false);
  const [resending, setResending] = useState<Message | null>(null);
  // Send again and Mark as sent change the row the pressed button was in, so focus goes to the heading, not the body.
  const heading = useRef<HTMLHeadingElement>(null);
  const toHeading = () => setTimeout(() => heading.current?.focus(), 0);
  const [problem, setProblem] = useState<string | null>(null);
  const rows = templates.data?.templates ?? [];
  const run = (go: () => Promise<unknown>) => () => { setProblem(null); go().catch((e: { code?: string }) => setProblem(MESSAGES[e.code ?? ''] ?? readFailure(e).words)); };
  const templateColumns: Column<Template>[] = [
    { id: 'name', header: t('whatsapp.col.name'), cell: (x) => x.name },
    { id: 'language', header: t('whatsapp.col.language'), cell: (x) => x.language },
    { id: 'params', header: t('whatsapp.col.params'), cell: (x) => String(x.params) },
    { id: 'approval', header: t('whatsapp.col.approval'), cell: (x) => t(`whatsapp.approval.${x.approval}`) },
    { id: 'actions', header: t('admin.users.col.actions'), cell: (x) => (
      <Menu label={t('whatsapp.templates.edit', { name: x.name })} items={[{ label: t('whatsapp.edit'), onSelect: () => setTemplate(x) }]} />
    ) },
  ];
  const messageColumns: Column<Message>[] = [
    { id: 'template', header: t('whatsapp.col.template'), cell: (m) => m.template },
    { id: 'phone', header: t('whatsapp.col.phone'), cell: (m) => m.phone },
    { id: 'status', header: t('whatsapp.col.status'), cell: (m) => t(`whatsapp.status.${m.status}`) },
    { id: 'code', header: t('whatsapp.col.code'), cell: (m) => m.errorCode ?? '' },
    { id: 'when', header: t('whatsapp.col.when'), cell: (m) => formatMoment(m.at) },
    { id: 'actions', header: t('admin.users.col.actions'), cell: (m) => (m.status !== 'unknown' ? null : (
      <Menu label={t('whatsapp.actionsFor', { phone: m.phone })} items={[
        { label: t('whatsapp.sendAgain'), onSelect: () => setResending(m) },
        { label: t('whatsapp.markSent'), onSelect: run(async () => { await sent.submit({ id: m.id }); later(t('whatsapp.markedSent')); toHeading(); }) },
      ]} />
    )) },
  ];
  if (!may) return <PageState title={t('whatsapp.title')} action={<HomeLink />}><p>{t('whatsapp.cannot')}</p></PageState>;
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>{t('whatsapp.title')}</h1>
      <p>{t('whatsapp.intro')}</p>
      {problem === null ? null : <div role="alert" className="kit-form-alert">{problem}</div>}
      <h2>{t('whatsapp.templates')}</h2>
      <div className="kit-actions">
        <button type="button" className="kit-button" onClick={() => setTemplate('new')}>{t('whatsapp.templates.add')}</button>
        <button type="button" className="kit-button" onClick={run(async () => { await sync.submit({}); later(t('whatsapp.templates.synced')); })}>{t('whatsapp.templates.sync')}</button>
        <button type="button" className="kit-button" onClick={() => setTesting(true)}>{t('whatsapp.test')}</button>
      </div>
      <DataTable caption={t('whatsapp.templates')} columns={templateColumns} rowKey={(x) => x.id} empty={t('whatsapp.templates.empty')} list={wholeList(templates, (d) => d.templates)} />
      <h2>{t('whatsapp.messages')}</h2>
      <p>{t('whatsapp.unknown.hint')}</p>
      <DataTable caption={t('whatsapp.messages')} columns={messageColumns} rowKey={(m) => m.id} empty={t('whatsapp.messages.empty')} list={wholeList(messages, (d) => d.messages)} />
      <ConfirmDialog open={resending !== null} onOpenChange={(o) => { if (!o) setResending(null); }} messages={MESSAGES} title={t('whatsapp.sendAgain.title')}
        body={t('whatsapp.sendAgain.body', { phone: resending?.phone ?? '' })} action={t('whatsapp.sendAgain')} done={t('whatsapp.sentAgain')}
        onConfirm={async () => { await again.submit({ id: resending?.id ?? '' }); toHeading(); }} />
      <Dialog open={template !== null} onOpenChange={(o) => { if (!o) setTemplate(null); }}
        title={template === null || template === 'new' ? t('whatsapp.templates.add') : t('whatsapp.templates.edit', { name: template.name })}>
        {template === null ? null : template === 'new' ? (
          <Form schema={templateSchema} saved={false} messages={MESSAGES} defaultValues={{ name: '', language: 'en', params: '0' }}
            onSubmit={async (v) => { await add.submit(v); setTemplate(null); later(t('whatsapp.saved')); }}>
            <TextField name="name" label={t('whatsapp.col.name')} hint={t('whatsapp.name.hint')} autoComplete="off" />
            <TextField name="language" label={t('whatsapp.col.language')} hint={t('whatsapp.language.hint')} autoComplete="off" />
            <TextField name="params" label={t('whatsapp.col.params')} inputMode="numeric" autoComplete="off" />
            <FormActions cancel={t('whatsapp.cancel')} submit={t('whatsapp.add')} />
          </Form>
        ) : (
          <Form schema={editSchema} saved={false} messages={MESSAGES} defaultValues={{ params: String(template.params) }}
            onSubmit={async (v) => { await edit.submit({ id: template.id, ...v }); setTemplate(null); later(t('whatsapp.saved')); }}>
            <TextField name="params" label={t('whatsapp.col.params')} inputMode="numeric" autoComplete="off" />
            <FormActions cancel={t('whatsapp.cancel')} submit={t('whatsapp.save')} />
          </Form>
        )}
      </Dialog>
      <Dialog open={testing} onOpenChange={setTesting} title={t('whatsapp.test')}>
        <Form schema={testSchema} saved={false} messages={MESSAGES} defaultValues={{ templateId: '', phone: '', params: '' }}
          onSubmit={async (v) => { await test.submit(v); setTesting(false); later(t('whatsapp.test.queued')); }}>
          <SelectField name="templateId" label={t('whatsapp.test.template')} placeholder={t('whatsapp.test.choose')} options={
            rows.filter((x) => x.approval === 'approved').map((x) => ({ value: x.id, label: `${x.name} (${x.language})` }))} />
          <TextField name="phone" label={t('whatsapp.test.phone')} autoComplete="off" inputMode="tel" />
          <TextAreaField name="params" label={t('whatsapp.test.params')} hint={t('whatsapp.test.params.hint')} rows={4} />
          <FormActions cancel={t('whatsapp.cancel')} submit={t('whatsapp.test.send')} />
        </Form>
      </Dialog>
    </>
  );
}
