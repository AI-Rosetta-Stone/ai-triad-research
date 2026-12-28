// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: what sits around the two texts: the code's checks, proposed new ideas, and why the change helps.

import type { ReviewedItem, ReviewText } from '@lib/debate/reflectionReview/types';
import { alreadyAdded, checkText, newIdeaEntry, textEdited } from './pastEditModel';
import { CONFIDENCE_WORDS, dayWords } from './pastEditWords';
import type { Draft, ScreenIdea } from './types';

export function Checks({ idea, text, edited }: { idea: ScreenIdea; text: ReviewText; edited: boolean }) {
  const checks = checkText(text.description, idea);
  // The form is asked of a change only: an idea left as it is isn't at fault here (t/3643).
  const threeLines = checks.threeLines || !textEdited(text, idea.current);
  // The command's findings are about the proposal as written; after an edit only the screen's own checks apply.
  const found = !edited && idea.item.status === 'done'
    ? idea.item.checks.filter(c => c.on === 'proposal' && c.check !== 'three_line_form' && c.check !== 'scope_not_checked')
    : [];
  if (threeLines && checks.scopeChecked && !checks.restored.length && !checks.newEntries.length && !found.length) return null;
  return (
    <ul className="past-edit-checks" aria-label="Checks on the proposed text">
      {checks.restored.map(r => <li key={r.entry} className="past-edit-back"><b>Restored</b> “{r.entry}”, from {dayWords(r.fromDate)}.</li>)}
      {checks.newEntries.map(n => (
        <li key={n.entry} className="past-edit-flag">
          <b>⚠ New, not from any earlier version:</b> “{n.entry}”. {n.reason ? <>The model&apos;s reason: “{n.reason}”</> : <>The model didn&apos;t mention adding it.</>}
        </li>
      ))}
      {!checks.scopeChecked && <li className="past-edit-flag"><b>⚠ Scope not checked.</b></li>}
      {!threeLines && <li className="past-edit-flag"><b>⚠ The text needs its three lines:</b> the idea, Encompasses, Excludes.</li>}
      {found.map(c => <li key={`${c.check}:${c.detail}`} className="past-edit-flag">⚠ {c.detail}</li>)}
    </ul>
  );
}

export function NewIdeas({ idea, item, draft, onDraft, disabled }: { idea: ScreenIdea; item: ReviewedItem; draft: Draft; onDraft: (draft: Draft) => void; disabled: boolean }) {
  return (
    <>
      {item.new_ideas.map((_, index) => {
        if (alreadyAdded(idea, index)) return null;
        const entry = newIdeaEntry(idea, index, draft.newIdeas[index]);
        const set = (next: typeof entry) => onDraft({ ...draft, newIdeas: { ...draft.newIdeas, [index]: next } });
        const near = item.checks.find(c => c.check === 'new_idea_near_copy' && c.on === `new_ideas[${index}]`);
        return (
          <div key={index} className="past-edit-box past-edit-new">
            <label>
              <input type="checkbox" checked={entry.ticked} disabled={disabled} onChange={e => set({ ...entry, ticked: e.target.checked })} />
              Also add this as a new idea
            </label>
            <input className="past-edit-title-field" aria-label="New idea title" value={entry.text.label} disabled={disabled}
              onChange={e => set({ ...entry, text: { ...entry.text, label: e.target.value } })} />
            <textarea aria-label="New idea text" value={entry.text.description} disabled={disabled}
              onChange={e => set({ ...entry, text: { ...entry.text, description: e.target.value } })} />
            <p className="past-edit-meta">It will be linked to this idea as one that assumes it.</p>
            {near && <div className="past-edit-banner" role="note"><strong>⚠ Very close to an existing idea:</strong> {near.detail} Read it before adding this one.</div>}
          </div>
        );
      })}
    </>
  );
}

export function Why({ idea }: { idea: ScreenIdea }) {
  const { item } = idea;
  if (item.status !== 'done') return null;
  const noChange = item.proposal.kind === 'no_change';
  return (
    <section className="past-edit-why" aria-label={noChange ? 'Why no change' : 'Why this helps'}>
      <h2>{noChange ? 'Why no change' : 'Why this helps'}</h2>
      <p>{item.summary}</p>
      {item.answers.length > 0 && <ul>{item.answers.map(a => <li key={a.problem}><b>{a.problem}</b> {a.how_the_proposal_deals_with_it}</li>)}</ul>}
      <p><b>Model&apos;s confidence:</b> {CONFIDENCE_WORDS[item.confidence]}</p>
      {item.could_not_tell && <p><b>Could not tell:</b> {item.could_not_tell}</p>}
    </section>
  );
}
