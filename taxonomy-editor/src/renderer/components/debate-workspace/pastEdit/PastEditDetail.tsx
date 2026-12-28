// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: one idea's card: how it changed, the current and proposed text, why, and the buttons (docs/ux/past-edit-review.md).

import { useState, type RefObject } from 'react';
import type { ReviewText } from '@lib/debate/reflectionReview/types';
import { acceptGate, acceptLabel, alreadyAdded, chipOf, newIdeaEntry, newIdeasLeftOut, textEdited, undoOffReason } from './pastEditModel';
import { CHIP_TONE } from './pastEditWords';
import { CardBanners } from './CardBanners';
import { Checks, NewIdeas, Why } from './CardExtras';
import { EarlierText } from './EarlierText';
import { HistorySteps } from './HistorySteps';
import { draftFor, proposalKey, savedText } from './proposalMemory';
import { ProposalTexts } from './ProposalTexts';
import type { AcceptRequest, Busy, Draft, Failure, PastEditActions, ScreenIdea } from './types';

interface Props {
  idea: ScreenIdea;
  /** When the run file last changed. */
  runUpdatedAt: string;
  draft: Draft;
  onDraft: (draft: Draft) => void;
  otherUnsaved: boolean;
  busy: Busy;
  /** Why the last action failed, and which one it was. */
  failure: Failure | null;
  titleRef: RefObject<HTMLHeadingElement | null>;
  actions: PastEditActions;
  onAct: (action: Exclude<Busy, null>, run: () => Promise<void>) => void;
  onNext: () => void;
}

const EMPTY: ReviewText = { label: '', description: '' };

/** The text the box starts with: what was being saved, else the proposal, else the idea as it is. */
function startingText({ item, current }: ScreenIdea, saved: ReviewText | undefined): ReviewText {
  if (saved) return saved;
  if (item.status === 'done' && item.proposal.kind === 'new_text') return { label: item.proposal.label, description: item.proposal.description };
  return current ?? EMPTY;
}

const isNoChange = ({ item }: ScreenIdea): boolean => item.status === 'done' && item.proposal.kind === 'no_change';

function tickedIdeas(idea: ScreenIdea, draft: Draft) {
  if (idea.item.status !== 'done') return [];
  return idea.item.new_ideas.flatMap((_, index) => {
    const entry = newIdeaEntry(idea, index, draft.newIdeas[index]);
    return entry.ticked && !alreadyAdded(idea, index) ? [{ index, ...entry.text }] : [];
  });
}

/** An accepted card: the text before and after, and the way back. */
function Accepted({ idea, busy, actions, onAct, onNext }: Props) {
  const { item, decision, current } = idea;
  const undoOff = undoOffReason(idea);
  return (
    <>
      <ProposalTexts before={decision?.previous ?? current ?? EMPTY} after={current ?? EMPTY} beforeHeading="Before this Accept" afterHeading="Current" />
      <div className="past-edit-actions">
        <div className="past-edit-row">
          <button type="button" className="btn" disabled={busy !== null || undoOff !== null} aria-describedby={undoOff ? 'past-edit-off-why' : undefined}
            onClick={() => onAct('undo', () => actions.undo(item.node_id))}>Undo</button>
          <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={onNext}>Next undecided</button>
        </div>
        {undoOff && <p className="past-edit-meta" id="past-edit-off-why">{undoOff}</p>}
      </div>
    </>
  );
}

/** Accept, Keep current and Skip, with why Accept is off written beside them. */
/** t/3643: the change moves details into new ideas, and Accept would leave the unticked ones out. */
function LeftOutWarning({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <p className="past-edit-flag" role="status">
      ⚠ This change moves details into {count} new idea{count === 1 ? '' : 's'} that you haven&apos;t ticked. Accepting leaves those details out.
    </p>
  );
}

function Decide({ idea, draft, otherUnsaved, busy, actions, onAct, text, edited, ticked }: Props & { text: ReviewText; edited: boolean; ticked: AcceptRequest['newIdeas'] }) {
  const id = idea.item.node_id;
  const noChange = isNoChange(idea);
  const disabled = busy !== null;
  const gate = acceptGate({ state: idea, text, otherUnsaved, supersededBy: idea.supersededBy?.id ?? null, addsNewIdea: ticked.length > 0 });
  const offWhy = gate.on ? null : gate.offReason ?? 'Nothing to accept unless you edit the text.';
  const leftOut = gate.on ? newIdeasLeftOut(idea, draft.newIdeas, text) : 0;
  const keep = (
    <button type="button" className={noChange ? 'btn btn-primary' : 'btn'} disabled={disabled} onClick={() => onAct('keep', () => actions.keep(id))}>Keep current</button>
  );
  const accept = (
    <button type="button" className={gate.on && !noChange ? 'btn btn-primary' : 'btn'} disabled={disabled || !gate.on} aria-describedby={offWhy ? 'past-edit-off-why' : undefined}
      onClick={() => onAct('accept', () => actions.accept({ nodeId: id, text, newIdeas: ticked, editedByPerson: edited || !!idea.decision?.edited_by_person }))}>
      {busy === 'accept' ? 'Saving…' : acceptLabel(textEdited(text, idea.current), ticked.length)}
    </button>
  );
  return (
    <div className="past-edit-actions">
      <div className="past-edit-row">
        {noChange ? <>{keep}{accept}</> : <>{accept}{keep}</>}
        <button type="button" className="btn" disabled={disabled} onClick={() => onAct('skip', () => actions.skip(id))}>Skip</button>
      </div>
      <LeftOutWarning count={leftOut} />
      {offWhy && <p className="past-edit-meta" id="past-edit-off-why">{offWhy}</p>}
    </div>
  );
}

/** A card still to be decided: the proposal can be edited, then accepted, kept or skipped. */
function Undecided(props: Props & { text: ReviewText; edited: boolean; onText: (text: ReviewText) => void }) {
  const { idea, draft, onDraft, busy, text, edited, onText } = props;
  const [editing, setEditing] = useState(false);
  const { item, current } = idea;
  const noChange = isNoChange(idea);
  const disabled = busy !== null;
  const ticked = tickedIdeas(idea, draft);
  return (
    <>
      <ProposalTexts before={current ?? EMPTY} after={text} beforeHeading="Current"
        afterHeading={noChange || item.status === 'failed' ? 'Your edit (optional)' : 'Proposed (you can edit)'}
        edit={{ editing, disabled, onToggle: () => setEditing(!editing), onChange: onText }} />
      <Checks idea={idea} text={text} edited={edited} />
      {item.status === 'done' && <NewIdeas idea={idea} item={item} draft={draft} onDraft={onDraft} disabled={disabled} />}
      <Decide {...props} ticked={ticked} />
    </>
  );
}

function Header({ idea, titleRef }: Pick<Props, 'idea' | 'titleRef'>) {
  const { item, current, usage } = idea;
  const chip = chipOf(idea);
  return (
    <>
      <div className="past-edit-row">
        <span className={`past-edit-chip past-edit-${CHIP_TONE[chip]}`}>{chip}</span>
        <span className="past-edit-meta"><code>{item.node_id}</code> · {idea.campName} · {item.category}</span>
      </div>
      <h2 className="past-edit-title" tabIndex={-1} ref={titleRef}>{current?.label ?? item.node_id}</h2>
      {usage && (
        <p className="past-edit-meta">
          This wording: used in {usage.wording.used} debates, challenged {usage.wording.challenged} times. Whole life: used in {usage.life.used}, challenged {usage.life.challenged}.
        </p>
      )}
    </>
  );
}

export function PastEditDetail(props: Props) {
  const { idea, onDraft: keepDraft, busy, failure, titleRef, actions, onAct } = props;
  const accepted = idea.decision?.state === 'accepted';
  const saved = savedText(idea, props.runUpdatedAt);
  const draft = draftFor(idea.item, props.draft);
  const onDraft = (next: Draft) => keepDraft({ ...next, over: proposalKey(idea.item) });
  const start = startingText(idea, saved.box);
  const text = draft.text ?? start;
  const edited = textEdited(text, start);
  const setText = (next: ReviewText) => onDraft({ ...draft, text: next });

  return (
    <article className="past-edit-detail" aria-label={idea.current?.label ?? idea.item.node_id}>
      <Header idea={idea} titleRef={titleRef} />
      <CardBanners idea={idea} text={text} failure={failure} actions={actions} onAct={onAct} busy={busy} />
      <div className="past-edit-cols">
        <Why idea={idea} />
        <section className="past-edit-texts" aria-label="Current and proposed text">
          {accepted ? <Accepted {...props} /> : <Undecided {...props} draft={draft} onDraft={onDraft} text={text} edited={edited} onText={setText} />}
          {!accepted && <EarlierText earlier={draft.earlier ?? saved.earlier} shown={text} edited={edited} disabled={busy !== null} onUse={setText} />}
        </section>
        <HistorySteps steps={idea.item.status === 'done' ? idea.item.steps : []} onUse={accepted || busy !== null ? undefined : setText} edited={edited} />
      </div>
    </article>
  );
}
