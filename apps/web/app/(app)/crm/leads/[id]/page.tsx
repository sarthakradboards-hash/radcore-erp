'use client';
// One lead (RAD-122 on RAD-109's contracts): its details, its enquiries and its timeline, newest first, and what can be
// done with it. Its phone and email show unmasked only to pii:read or leads:contact, and the server logs that look; for
// everyone else they're masked (RAD-40). An enquiry's message is what the outsider wrote: it's shown as text, never as
// markup (RC-173). leads:write works the lead; an unowned one becomes the worker's when they work only their own (D-11).
import { formatDate, formatMoment, formatMoney } from '@radcore/lib-common';
import { getLead, getLeadLists, LEAD_STAGES, listLeads, moveLead } from '@radcore/lib-crm/contract';
import { listOrders, listQuotes } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { announce } from '../../../../../components/ui/live-region.tsx';
import { Pii } from '../../../../../components/ui/masked.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { LEAD_MESSAGES, leadName, ownerText, shownStep, stageName } from '../../shared.ts';
import { AssignDialog, EditDialog, FollowUpDialog, LostDialog, MoveDialog, PlanDialog, ReplyDialog } from './lead-dialogs.tsx';

type Dialogs = 'followUp' | 'move' | 'plan' | 'reply' | 'edit' | 'assign' | 'lost' | null;

export default function LeadPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const mayWrite = me.permissions.includes('leads:write');
  const q = useApiQuery(getLead, { id });
  const listsQ = useApiQuery(getLeadLists, {});
  const lists = listsQ.data;
  const [dialog, setDialog] = useState<Dialogs>(null);
  const lead = q.data;
  useCrumb(lead === undefined ? null : leadName(lead.name, lead.phone));
  const maySee = me.permissions.includes('sales:read');
  const quotes = useApiList(listQuotes, { filter: { leadId: id } }, { enabled: maySee });
  const orders = useApiList(listOrders, { filter: { leadId: id } }, { enabled: maySee });
  const move = useApiMutation(moveLead, { invalidates: [getLead, listLeads] });
  const [problem, setProblem] = useState<string | null>(null);

  // A failed background refresh keeps what is on screen: only a first read that fails replaces it.
  const failure = (lead === undefined ? q.error : null) ?? (lists === undefined ? listsQ.error : null);
  if (failure !== null) {
    return <Missing back={<Link href="/crm/board">{t('crm.board.title')}</Link>} text={t('crm.missing')} error={failure}
      retry={() => { void q.refetch(); void listsQ.refetch(); }} />;
  }
  if (lead === undefined || lists === undefined) return <p>{t('loading')}</p>;
  const open = (which: Exclude<Dialogs, null>) => () => setDialog(which);
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const plan = lists.plans.find((p) => p.id === lead.planId);
  const step = plan === undefined ? null : shownStep(plan.steps, lead.planStep);
  const lostReason = lists.lostReasons.find((r) => r.id === lead.lostReasonId);
  // One live quote at a time: a declined or expired one lets the lead be quoted again (RAD-229).
  const mayQuote = mayWrite && me.permissions.includes('sales:write') && maySee && !quotes.isPending && quotes.error === null
    && !quotes.items.some((x) => x.status !== 'declined' && x.status !== 'expired');
  // The button just pressed goes with the old stage, so focus moves to the heading rather than dropping to the top.
  const moved = (stage: 'converted' | 'lost') => setTimeout(() => {
    const heading = document.querySelector<HTMLElement>('#main h1');
    if (heading !== null) { heading.tabIndex = -1; heading.focus(); }
    announce(t('crm.move.done', { stage: stageName(stage) }));
  }, 0);
  const won = () => {
    if (move.isPending) return;
    setProblem(null);
    move.submit({ id, stage: 'converted' }).then(
      () => moved('converted'),
      (e: unknown) => setProblem(e instanceof ApiError ? LEAD_MESSAGES[e.code] ?? e.message : t('error.title')),
    );
  };
  // A lost lead did not pass through the stages before it, so its bar shows only where it is.
  const steps = (lead.stage === 'lost' ? ['lost'] as const : LEAD_STAGES.filter((s) => s !== 'lost'))
    .map((s) => ({ key: s, label: stageName(s) }));
  const linked = [
    ...quotes.items.map((x) => ({ label: t('crm.lead.quote', { number: x.number ?? t('sales.draft') }), href: `/sales/quotes/${x.id}` })),
    ...orders.items.map((x) => ({ label: t('crm.lead.order', { number: x.number ?? t('sales.draft') }), href: `/sales/orders/${x.id}` })),
  ];
  return (
    <>
      {problem === null ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {quotes.error === null && orders.error === null ? null : <p role="alert" className="kit-form-alert">{t('crm.lead.docsFailed')}</p>}
      {lead.owner === null ? <p className="admin-notice">{t('crm.unowned')}</p> : null}
      {lead.optedOutAt === null ? null : <p className="admin-notice">{t('crm.optedOut', { date: formatMoment(lead.optedOutAt) })}</p>}
      <FormView
        actions={mayWrite ? (
          <>
            {lead.stage === 'converted' ? null : <button type="button" className="kit-button" aria-disabled={move.isPending || undefined} onClick={won}>{t('crm.action.won')}</button>}
            {lead.stage === 'lost' ? null : <button type="button" className="kit-button" onClick={open('lost')}>{t('crm.action.lost')}</button>}
            <button type="button" className="kit-button" onClick={open('followUp')}>{t('crm.action.followUp')}</button>
            {mayQuote ? <Link className="kit-button kit-button-primary" href={`/crm/leads/${id}/quote`}>{t('crm.action.quote')}</Link> : null}
          </>
        ) : null}
        more={mayWrite ? [
          { label: t('crm.action.stage'), onSelect: open('move') },
          { label: t('crm.action.plan'), onSelect: open('plan') },
          lead.optedOutAt === null ? { label: t('crm.action.reply'), onSelect: open('reply') } : null,
          { label: t('crm.action.edit'), onSelect: open('edit') },
          { label: t('crm.action.assign'), onSelect: open('assign') },
        ].filter((x) => x !== null) : []}
        badge={stageName(lead.stage)}
        status={<StatusBar label={t('crm.stage')} steps={steps} current={lead.stage} />}
        linked={linked.length === 0 ? undefined : <RelatedRecords label={t('crm.lead.related')} links={linked} />}
        title={leadName(lead.name, lead.phone)}
        fields={(
          <dl className="admin-facts" aria-label={t('crm.facts')}>
            <dt>{t('crm.phone')}</dt><dd><Pii value={lead.phone} /></dd>
            <dt>{t('crm.email')}</dt><dd>{lead.email === null ? t('crm.none') : <Pii value={lead.email} />}</dd>
            <dt>{t('crm.stage')}</dt><dd>{stageName(lead.stage)}</dd>
            {lostReason === undefined ? null : <><dt>{t('crm.lostReason')}</dt><dd>{lostReason.label}</dd></>}
            <dt>{t('crm.owner')}</dt><dd>{ownerText(lead.owner, me.user.id)}</dd>
            <dt>{t('crm.followUpOn')}</dt><dd>{lead.followUpOn === null ? t('crm.followUpNone') : formatDate(lead.followUpOn)}</dd>
            {plan === undefined ? null : (
              <><dt>{t('crm.plan')}</dt><dd>{step === null ? plan.name : t('crm.plan.step', { plan: plan.name, step: String(step) })}</dd></>
            )}
            <dt>{t('crm.value')}</dt><dd>{lead.value === null ? t('crm.none') : formatMoney(lead.value)}</dd>
            <dt>{t('crm.score')}</dt><dd>{lead.score === null ? t('crm.none') : String(lead.score)}</dd>
            <dt>{t('crm.modelWanted')}</dt><dd>{lead.modelWanted ?? t('crm.none')}</dd>
            <dt>{t('crm.notes')}</dt><dd className="crm-message">{lead.notes ?? t('crm.none')}</dd>
          </dl>
        )}
        tabsLabel={t('crm.lead.tabs')}
        tabs={[
          { key: 'enquiries', label: t('crm.enquiries'), content: (
            <ol className="crm-list">
              {lead.enquiries.map((e, n) => (
                <li key={n}>
                  <p className="crm-list-head">{t('crm.enquiry.at', { source: t(`crm.enquiry.source.${e.source}`), when: formatMoment(e.receivedAt) })}</p>
                  <p className="crm-message">{e.message ?? t('crm.enquiry.noMessage')}</p>
                </li>
              ))}
            </ol>
          ) },
          { key: 'timeline', label: t('crm.timeline'), content: (
            <>
              {lead.activities.length === 0 ? <p>{t('crm.timeline.empty')}</p> : (
                <ol className="crm-list">
                  {lead.activities.map((a, n) => {
                    const what = a.kind === 'follow_up' ? t('crm.activity.follow_up')
                      : a.kind === 'quick_reply' ? t('crm.activity.quick_reply', { title: a.note ?? '' })
                      : a.kind === 'owner' ? (a.subject === null ? t('crm.activity.owner.none') : t('crm.activity.owner', { who: a.subject }))
                      : a.subject === null ? t('crm.activity.stage', { stage: a.stage === null ? '' : stageName(a.stage) })
                      : t('crm.activity.stage.why', { stage: a.stage === null ? '' : stageName(a.stage), why: a.subject });
                    return (
                      <li key={n}>
                        <p className="crm-list-head">
                          {t('crm.activity.by', { what, who: a.by.displayName ?? t('crm.activity.someone'), when: formatMoment(a.at) })}
                        </p>
                        {a.kind === 'quick_reply' || a.note === null ? null : <p className="crm-message">{a.note}</p>}
                      </li>
                    );
                  })}
                </ol>
              )}
            </>
          ) },
        ]} />

      {/* Mounted only while open, so each one starts from the lead as it is now. */}
      {dialog === 'followUp' ? <FollowUpDialog id={id} open onOpenChange={shut} /> : null}
      {dialog === 'move' ? <MoveDialog lead={lead} lists={lists} open onOpenChange={shut} /> : null}
      {dialog === 'plan' ? <PlanDialog lead={lead} lists={lists} open onOpenChange={shut} /> : null}
      {dialog === 'reply' ? <ReplyDialog id={id} lists={lists} open onOpenChange={shut} /> : null}
      {dialog === 'edit' ? <EditDialog lead={lead} open onOpenChange={shut} /> : null}
      {dialog === 'assign' ? <AssignDialog id={id} open onOpenChange={shut} /> : null}
      {dialog === 'lost' ? <LostDialog lead={lead} onClose={() => setDialog(null)}
        onMoved={() => { setDialog(null); moved('lost'); }} /> : null}
    </>
  );
}

