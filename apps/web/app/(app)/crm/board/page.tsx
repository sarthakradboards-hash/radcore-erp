'use client';
// The pipeline board (RAD-122 on RAD-109's contracts): a column for each stage, each lead a card in its stage's column,
// latest enquiry first. A card is dragged to another column with the browser's own drag and drop, or, the way that works
// for everyone (keyboard, screen readers, touch), moved with its "Move to" menu (the kit's Radix menu). Lost asks for a
// reason. Every move is the server's moveLead; the board draws what it sends and words what it refuses. No new library
// (the coordinator on RAD-122). Phones are the server's last-4 mask, as on every lead list (RC-041).
import { captureLead, LEAD_STAGES, listLeads, moveLead } from '@radcore/lib-crm/contract';
import Link from 'next/link';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { Menu } from '../../../../components/ui/dialog/menu.tsx';
import { PageHead } from '../../../../components/ui/page/page-head.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { announce, later } from '../../../../components/ui/live-region.tsx';
import { Pii } from '../../../../components/ui/masked.tsx';
import { BoardColumn } from '../../../../components/ui/record/board.tsx';
import { useApiList, useApiMutation } from '../../../../lib/api/query.ts';
import { ApiError } from '../../../../lib/api-client.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../admin/shared.tsx';
import { ViewSwitch } from '../view-switch.tsx';
import { LostDialog } from '../leads/[id]/lead-dialogs.tsx';
import { CRM_MESSAGES, droppedId, emptyIsLeftOut, LEAD_MESSAGES, leadName, ownerText, stageName, type Stage } from '../shared.ts';

type Lead = z.output<typeof listLeads.output>['items'][number];
type Whose = 'all' | 'me' | 'none';
const DRAG_TYPE = 'application/x-radcore-lead';

type Props = {
  meId: string; mayWrite: boolean; onMove: (lead: Lead, to: Stage) => void;
  /** The card this page is dragging: kept on drag start, taken (and cleared) by the drop. */
  onDrag: (lead: Lead) => void; takeDragged: () => Lead | null;
};

/** After a move, once the lists have refetched and drawn, focus follows the card to its new column, or that column's
 * heading while the card isn't on its first page, so a keyboard user isn't dropped back at the top (e2e-2 on #358). */
const focusMoved = (id: string, stage: Stage) => requestAnimationFrame(() => {
  const column = document.querySelector(`[data-stage="${stage}"]`);
  (column?.querySelector<HTMLElement>(`[data-lead="${id}"] a`) ?? column?.querySelector<HTMLElement>('h2'))?.focus();
});

function Card({ lead, meId, mayWrite, onMove, onDrag }: { lead: Lead } & Props) {
  const name = leadName(lead.name, lead.phone);
  return (
    <li className="board-card" draggable={mayWrite} data-lead={lead.id}
      onDragStart={(e) => {
        onDrag(lead);
        e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ id: lead.id }));
        e.dataTransfer.effectAllowed = 'move';
      }}>
      <p className="crm-list-head"><Link href={`/crm/leads/${lead.id}`}>{name}</Link></p>
      <p><Pii value={lead.phone} /></p>
      <p className="kit-field-hint">{ownerText(lead.owner, meId)}</p>
      {mayWrite ? (
        <Menu
          // Seen as "Move to…"; the lead's name follows for speech, so each button reads differently and voice control still finds it by its words.
          label={<>{t('crm.board.moveFor')} <span className="visually-hidden">{name}</span></>} items={LEAD_STAGES.filter((s) => s !== lead.stage)
          .map((s) => ({ label: t('crm.board.moveTo', { stage: stageName(s) }), onSelect: () => onMove(lead, s) }))} />
      ) : null}
    </li>
  );
}

const capture = captureLead.input.shape;
const quickSchema = z.object({ phone: capture.phone, name: emptyIsLeftOut(capture.name) });

/** Quick create at the top of the New column: a phone and a name. The full form is "Add a lead". */
function QuickAdd() {
  const [open, setOpen] = useState(false);
  const add = useApiMutation(captureLead, { invalidates: [listLeads] });
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(false);
  // Focus follows: into the form when it opens, back to the button when it closes.
  useEffect(() => {
    if (open !== was.current) box.current?.querySelector<HTMLElement>(open ? 'input' : 'button')?.focus();
    was.current = open;
  }, [open]);
  return (
    <div ref={box}>
      {!open ? <button type="button" className="kit-button" onClick={() => setOpen(true)}>{t('crm.board.quickAdd')}</button> : (
        <Form aria-label={t('crm.board.quickAdd')} schema={quickSchema} saved={false} messages={CRM_MESSAGES} defaultValues={{ phone: '', name: '' }}
          onSubmit={async (v) => {
            const { id, repeat } = await add.submit({ ...v, source: 'manual' });
            setOpen(false);
            later(!repeat ? t('crm.capture.added') : id === undefined ? t('crm.capture.joinedHidden') : t('crm.capture.joined'));
          }}>
          <TextField name="phone" label={t('crm.capture.phone')} type="tel" inputMode="tel" autoComplete="off" />
          <TextField name="name" label={t('crm.capture.name')} autoComplete="off" />
          <div className="kit-actions">
            <button type="button" className="kit-button" onClick={() => setOpen(false)}>{t('crm.cancel')}</button>
            <SubmitButton>{t('crm.capture.save')}</SubmitButton>
          </div>
        </Form>
      )}
    </div>
  );
}

function Column({ stage, whose, ...props }: { stage: Stage; whose: Whose } & Props) {
  const list = useApiList(listLeads, { filter: { stage, ...(whose === 'all' ? {} : { owner: whose }) } }, { limit: 50 });
  const { mayWrite, onMove, takeDragged } = props;
  const [over, setOver] = useState(false);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    // The lead comes from the card this page started dragging, never from the drop's data, which any page could send.
    const lead = takeDragged();
    if (lead !== null && lead.id === droppedId(e.dataTransfer.getData(DRAG_TYPE)) && lead.stage !== stage) onMove(lead, stage);
  };
  return (
    <BoardColumn stage={stage} title={stageName(stage)} failed={list.error} pending={list.isPending} count={list.items.length}
      empty={t('crm.board.empty')} over={over} head={stage === 'new' && mayWrite ? <QuickAdd /> : null}
      more={list.hasNextPage ? { label: t('crm.board.more'), busy: list.isFetchingNextPage, onClick: () => list.fetchNextPage() } : undefined}
      section={{
        onDragOver: (e) => { if (mayWrite && e.dataTransfer.types.includes(DRAG_TYPE)) { e.preventDefault(); setOver(true); } },
        onDragLeave: () => setOver(false), onDrop: drop,
      }}>
      {list.items.map((l) => <Card key={l.id} lead={l} {...props} />)}
    </BoardColumn>
  );
}

export default function LeadBoardPage() {
  const me = useMe();
  const mayWrite = me.permissions.includes('leads:write');
  const [whose, setWhose] = useState<Whose>('all');
  const [lost, setLost] = useState<Lead | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const dragged = useRef<Lead | null>(null);
  const move = useApiMutation(moveLead, { invalidates: [listLeads] });
  const onMove = (lead: Lead, to: Stage) => {
    setProblem(null);
    if (to === 'lost') { setLost(lead); return; }
    move.submit({ id: lead.id, stage: to }).then(
      () => { focusMoved(lead.id, to); announce(t('crm.board.moved', { name: leadName(lead.name, lead.phone), stage: stageName(to) })); },
      (e: unknown) => setProblem(e instanceof ApiError ? LEAD_MESSAGES[e.code] ?? e.message : t('error.title')),
    );
  };
  return (
    <>
      <PageHead title={t('crm.board.title')} intro={t('crm.board.intro')} actions={<ViewSwitch on="board" />} />
      <div className="admin-toolbar">
        <ChoiceButtons<Whose> label={t('crm.leads.whose')} value={whose} onChange={setWhose} options={[
          { value: 'all', label: t('crm.leads.whose.all') }, { value: 'me', label: t('crm.leads.whose.mine') },
          { value: 'none', label: t('crm.leads.whose.none') },
        ]} />
      </div>
      {problem === null ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      <div className="board board-leads">
        {LEAD_STAGES.map((s) => <Column key={s} stage={s} whose={whose} meId={me.user.id} mayWrite={mayWrite} onMove={onMove}
          onDrag={(l) => { dragged.current = l; }} takeDragged={() => { const l = dragged.current; dragged.current = null; return l; }} />)}
      </div>
      {lost === null ? null : (
        <LostDialog lead={lost} onClose={() => setLost(null)}
          onMoved={() => {
            const l = lost;
            setLost(null);
            // After the dialog has handed focus back to the menu button, which the move takes off the board.
            setTimeout(() => { focusMoved(l.id, 'lost'); announce(t('crm.board.moved', { name: leadName(l.name, l.phone), stage: stageName('lost') })); }, 0);
          }} />
      )}
    </>
  );
}
