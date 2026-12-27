// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: the notes above a card: what is off, and what was decided (docs/ux/past-edit-review.md, "When something is off").

import type { ReviewText } from '@lib/debate/reflectionReview/types';
import { changedSince } from './pastEditModel';
import { easternWords } from './pastEditWords';
import type { Busy, PastEditActions, ScreenIdea } from './types';

interface Props {
  idea: ScreenIdea;
  /** The text in the box, for "Copy proposed text". */
  text: ReviewText;
  busy: Busy;
  failure: { action: Exclude<Busy, null>; message: string } | null;
  actions: PastEditActions;
  onAct: (action: Exclude<Busy, null>, run: () => Promise<void>) => void;
}

function Banner({ done, children }: { done?: boolean; children: React.ReactNode }) {
  return <div className={done ? 'past-edit-banner past-edit-done' : 'past-edit-banner'} role="status">{children}</div>;
}

/** What went wrong or moved under the person's feet. */
function Warnings({ idea, text, failure, actions }: Props) {
  const { item, decision, recovery, supersededBy } = idea;
  const changed = (!decision || decision.state === 'accepting') && item.status === 'done' && changedSince(idea);
  return (
    <>
      {failure && <Banner><strong>{failure.action === 'accept' ? 'Not accepted. Nothing was saved.' : 'That did not work.'}</strong><p>{failure.message}</p></Banner>}
      {item.status === 'failed' && <Banner><strong>No proposal: the model&apos;s answer couldn&apos;t be read.</strong><p>{item.error}</p></Banner>}
      {recovery === 'matches_neither' && (
        <Banner>
          <strong>An Accept was interrupted, and the file now holds neither your text nor the old one. Nothing was repaired.</strong>
          <p>“Current” shows what is in the file. The box holds your text.</p>
        </Banner>
      )}
      {recovery === 'nothing_saved' && (
        <Banner><strong>An Accept was interrupted before anything was saved.</strong><p>The idea is unchanged. Your text is still in the box.</p></Banner>
      )}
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
      {idea.finishedByRecovery && <Banner done><strong>An Accept was interrupted. It has now been finished.</strong></Banner>}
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
