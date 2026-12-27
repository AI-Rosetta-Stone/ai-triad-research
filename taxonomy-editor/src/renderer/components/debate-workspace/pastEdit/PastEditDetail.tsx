// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: one idea's card: how it changed, the current and proposed text, why, and the buttons (docs/ux/past-edit-review.md).

import { useState, type RefObject } from 'react';
import type { ReviewText } from '@lib/debate/reflectionReview/types';
import { acceptGate, acceptLabel, alreadyAdded, chipOf, newIdeaEntry, textEdited } from './pastEditModel';
import { CHIP_TONE } from './pastEditWords';
import { CardBanners } from './CardBanners';
import { Checks, NewIdeas, Why } from './CardExtras';
import { HistorySteps } from './HistorySteps';
import { ProposalTexts } from './ProposalTexts';
import type { AcceptRequest, Busy, Draft, PastEditActions, ScreenIdea } from './types';

interface Props {
  idea: ScreenIdea;
  draft: Draft;
  onDraft: (draft: Draft) => void;
  otherUnsaved: boolean;
  busy: Busy;
  /** Why the last action failed, and which one it was. */
  failure: { action: Exclude<Busy, null>; message: string } | null;
  titleRef: RefObject<HTMLHeadingElement | null>;
  actions: PastEditActions;
  onAct: (action: Exclude<Busy, null>, run: () => Promise<void>) => void;
  onNext: () => void;
}

const EMPTY: ReviewText = { label: '', description: '' };

/** The text the box starts with: what was being saved, else the proposal, else the idea as it is. */
function startingText({ item, decision, current }: ScreenIdea): ReviewText {
  if (decision?.final) return decision.final;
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
  return (
    <>
      <ProposalTexts before={decision?.previous ?? current ?? EMPTY} after={current ?? EMPTY} beforeHeading="Before this Accept" afterHeading="Current" />
      <div className="past-edit-actions">
        <div className="past-edit-row">
          <button type="button" className="btn" disabled={busy !== null} onClick={() => onAct('undo', () => actions.undo(item.node_id))}>Undo</button>
          <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={onNext}>Next undecided</button>
        </div>
      </div>
    </>
  );
}

/** Accept, Keep current and Skip, with why Accept is off written beside them. */
function Decide({ idea, otherUnsaved, busy, actions, onAct, text, edited, ticked }: Props & { text: ReviewText; edited: boolean; ticked: AcceptRequest['newIdeas'] }) {
  const id = idea.item.node_id;
  const noChange = isNoChange(idea);
  const disabled = busy !== null;
  const gate = acceptGate({ state: idea, text, otherUnsaved, supersededBy: idea.supersededBy?.id ?? null, addsNewIdea: ticked.length > 0 });
  const offWhy = gate.on ? null : gate.offReason ?? 'Nothing to accept unless you edit the text.';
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
  const { idea, draft, onDraft, busy, failure, titleRef, actions, onAct } = props;
  /** A past wording waiting for "replace your edited text?". */
  const [replacement, setReplacement] = useState<ReviewText | null>(null);
  const accepted = idea.decision?.state === 'accepted';
  const start = startingText(idea);
  const text = draft.text ?? start;
  const edited = textEdited(text, start);
  const setText = (next: ReviewText) => onDraft({ ...draft, text: next });
  const use = (next: ReviewText) => {
    if (edited) setReplacement(next);
    else setText(next);
  };

  return (
    <article className="past-edit-detail" aria-label={idea.current?.label ?? idea.item.node_id}>
      <Header idea={idea} titleRef={titleRef} />
      <CardBanners idea={idea} text={text} failure={failure} actions={actions} onAct={onAct} busy={busy} />
      <div className="past-edit-cols">
        <Why idea={idea} />
        <section className="past-edit-texts" aria-label="Current and proposed text">
          {replacement && (
            <div className="past-edit-banner" role="alertdialog" aria-label="Replace your edited text?">
              <strong>Replace your edited text with this wording?</strong>
              <div className="past-edit-row">
                <button type="button" className="btn" onClick={() => { setText(replacement); setReplacement(null); }}>Replace</button>
                <button type="button" className="btn" onClick={() => setReplacement(null)}>Keep my text</button>
              </div>
            </div>
          )}
          {accepted ? <Accepted {...props} /> : <Undecided {...props} text={text} edited={edited} onText={setText} />}
        </section>
        <HistorySteps steps={idea.item.status === 'done' ? idea.item.steps : []} onUse={accepted || busy !== null ? undefined : use} />
      </div>
    </article>
  );
}
