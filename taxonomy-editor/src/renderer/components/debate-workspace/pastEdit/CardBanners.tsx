// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: the notes above a card: what is off, and what was decided (docs/ux/past-edit-review.md, "When something is off").

import type { ReviewText } from '@lib/debate/reflectionReview/types';
import { changedSince, neitherReason } from './pastEditModel';
import { easternWords } from './pastEditWords';
import type { Busy, Failure, PastEditActions, ScreenIdea } from './types';

interface Props {
  idea: ScreenIdea;
  /** The text in the box, for "Copy proposed text". */
  text: ReviewText;
  busy: Busy;
  failure: Failure | null;
  actions: PastEditActions;
  onAct: (action: Exclude<Busy, null>, run: () => Promise<void>) => void;
}

function Banner({ done, children }: { done?: boolean; children: React.ReactNode }) {
  return <div className={done ? 'past-edit-banner past-edit-done' : 'past-edit-banner'} role="status">{children}</div>;
}

/** The heading of a failed action, from the state found afterwards: "nothing was saved" only when that is known. */
function failureTitle({ action, refused }: Failure, { decision, recovery }: ScreenIdea): string {
  const state = decision?.state;
  if (action === 'accept') {
    if (!refused && state === 'accepted') return 'The Accept reported a problem, but the change is saved.';
    return refused || recovery === 'nothing_saved' ? 'Not accepted. Nothing was saved.' : 'Not accepted.';
  }
  if (action === 'undo') {
    return !refused && state === 'undone' ? 'The Undo reported a problem, but the earlier wording is back.' : 'Not undone.';
  }
  return 'That did not work.';
}

/** An Accept or Undo that stopped partway and was not finished. */
function Interrupted({ idea }: Pick<Props, 'idea'>) {
  const { decision, recovery } = idea;
  if (recovery === 'matches_neither') {
    return (
      <Banner>
        <strong>{neitherReason(idea)}</strong>
        <p>“Current” shows what is in the file. The box holds {decision?.state === 'undoing' ? 'the text you accepted' : 'your text'}.</p>
      </Banner>
    );
  }
  if (recovery !== 'nothing_saved') return null;
  // A stopped Undo is put back to accepted; a stopped Accept stays unfinished.
  return decision?.state === 'accepted'
    ? <Banner><strong>An Undo was interrupted before anything was saved.</strong><p>The idea is still accepted.</p></Banner>
    : <Banner><strong>An Accept was interrupted before anything was saved.</strong><p>The idea is unchanged. Your text is still in the box.</p></Banner>;
}

/** What went wrong or moved under the person's feet. */
function Warnings({ idea, text, failure, actions }: Props) {
  const { item, decision, recovery, supersededBy } = idea;
  const open = !decision || decision.state === 'accepting' || decision.state === 'undone';
  const changed = open && recovery !== 'matches_neither' && item.status === 'done' && changedSince(idea);
  return (
    <>
      {failure && <Banner><strong>{failureTitle(failure, idea)}</strong><p>{failure.message}</p></Banner>}
      {item.status === 'failed' && <Banner><strong>No proposal: the model&apos;s answer couldn&apos;t be read.</strong><p>{item.error}</p></Banner>}
      <Interrupted idea={idea} />
      {changed && (
        <Banner>
          <strong>This idea changed after the proposal was made. Accept is off.</strong>
          <p>The box still holds the proposed text. “Current” shows the idea as it is now. Run the review again for this idea to get a new proposal.</p>
          <button type="button" className="btn" onClick={() => { void navigator.clipboard.writeText(`${text.label}\n${text.description}`); }}>Copy proposed text</button>
        </Banner>
      )}
      {supersededBy && (
        <Banner>
          <strong>This idea has been replaced by another one.</strong>{' '}
          <button type="button" className="past-edit-link" onClick={() => actions.openIdea(supersededBy.id)}>{supersededBy.label}</button>
        </Banner>
      )}
    </>
  );
}

/** What was decided, and what Accept or Undo left behind. */
function Outcome({ idea, busy, actions, onAct }: Props) {
  const { item, decision } = idea;
  // Accepted or undone: either can be left without its plain description.
  const retry = idea.plainDescriptionMissing && (
    <p>
      Plain description missing.{' '}
      <button type="button" className="btn" disabled={busy !== null} onClick={() => onAct('retry', () => actions.retryPlainDescription(item.node_id))}>Retry plain description</button>
    </p>
  );
  return (
    <>
      {idea.finishedByRecovery && <Banner done><strong>An {decision?.state === 'undone' ? 'Undo' : 'Accept'} was interrupted. It has now been finished.</strong></Banner>}
      {decision?.state === 'undone' && (
        <Banner done>
          <strong>Undone on {easternWords(decision.at)}. The earlier wording is back.</strong>
          {(decision.new_ideas ?? []).map(added => (
            <p key={added.id}>
              An idea added by that Accept is still there:{' '}
              <button type="button" className="past-edit-link" onClick={() => actions.openIdea(added.id)}>{added.label}</button>. Retire it if you don&apos;t want it.
            </p>
          ))}
          {retry}
        </Banner>
      )}
      {decision?.state === 'accepted' && (
        <Banner done>
          <strong>Accepted on {easternWords(decision.at)}.</strong>
          {retry}
        </Banner>
      )}
    </>
  );
}

export function CardBanners(props: Props) {
  return (
    <>
      <Warnings {...props} />
      <Outcome {...props} />
    </>
  );
}
