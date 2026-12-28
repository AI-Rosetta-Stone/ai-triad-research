// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: the screen's rules, on the made-up example files of t/3563.

import { describe, it, expect } from 'vitest';
import { EXAMPLE_REVIEW_RUN, EXAMPLE_REVIEW_DECISIONS } from '@lib/debate/reflectionReview/fixtures/example';
import { reviewTextHash, type ReviewedItem } from '@lib/debate/reflectionReview/types';
import { acceptGate, acceptLabel, checkText, chipOf, hasThreeLineForm, newIdeasLeftOut, shownIdeas, stepKind, wordDiff, type AcceptInputs, type IdeaState } from './pastEditModel';

const [fix, steady, failed] = EXAMPLE_REVIEW_RUN.items;
const narrowed = (fix as ReviewedItem).steps[1];
const current = { label: narrowed.label, description: narrowed.description };
const proposal = (fix as ReviewedItem).proposal as { label: string; description: string };
const open: IdeaState = { item: fix, current };
const gate = (over: Partial<AcceptInputs> = {}) => acceptGate({ state: open, text: proposal, otherUnsaved: false, supersededBy: null, addsNewIdea: false, ...over });

describe('chips and the list', () => {
  it('names each state', () => {
    const s = steady as ReviewedItem;
    expect(chipOf(open)).toBe('Fix proposed');
    expect(chipOf({ item: s, current: s.steps[0] })).toBe('No change');
    expect(chipOf({ item: fix, current: { label: 'other', description: 'other' } })).toBe('Changed since');
    expect(chipOf({ item: fix, current: null })).toBe('Changed since');
    expect(chipOf({ item: failed, current: null })).toBe('Needs attention');
    expect(chipOf({ item: fix, current, recovery: 'nothing_saved' })).toBe('Interrupted');
    expect(chipOf({ item: fix, current, recovery: 'matches_neither' })).toBe('Needs attention');
    expect(chipOf({ item: fix, current: proposal, decision: EXAMPLE_REVIEW_DECISIONS.decisions['saf-desires-901'] })).toBe('Accepted');
  });
  it('shows the undecided by default, with an undone idea among them, and can put the least sure first', () => {
    const ideas: IdeaState[] = [
      open,
      { item: steady, current: null, decision: EXAMPLE_REVIEW_DECISIONS.decisions['saf-desires-902'] },
      { item: failed, current: null },
    ];
    expect(shownIdeas(ideas, 'undecided', 'as_run').map(s => s.item.node_id)).toEqual(['saf-desires-901', 'acc-beliefs-901']);
    expect(shownIdeas(ideas, 'undecided', 'least_sure')[0].item.node_id).toBe('acc-beliefs-901');
    expect(shownIdeas(ideas, 'decided', 'as_run')).toHaveLength(1);
    expect(shownIdeas(ideas, 'attention', 'as_run').map(s => s.item.node_id)).toEqual(['acc-beliefs-901']);
    expect(shownIdeas([{ ...open, decision: { state: 'undone', at: 'x', edited_by_person: false } }], 'undecided', 'as_run')).toHaveLength(1);
  });
});

describe('the text in the box', () => {
  it('words a past step from the measurement', () => {
    expect((fix as ReviewedItem).steps.map(stepKind)).toEqual(['First wording', 'Replaced part of the idea']);
    expect(stepKind({ ...narrowed, direction: 'more_general' })).toBe('Made more general');
    expect(stepKind({ ...narrowed, scope_checked: false })).toBe('Scope not checked');
  });
  it('says what was restored and from when, and marks what is in no earlier wording', () => {
    expect(checkText(proposal.description, open).restored.map(r => [r.entry, r.fromDate])).toEqual([['release testing', '2026-05-25'], ['named testers', '2026-05-25'], ['published results', '2026-05-25']]);
    const invented = proposal.description.replace('published results', 'moon landings');
    expect(checkText(invented, open).newEntries).toEqual([{ entry: 'moon landings', reason: null }]);
  });
  it('knows the three-line form', () => {
    expect(hasThreeLineForm(proposal.description)).toBe(true);
    expect(hasThreeLineForm('One line. Encompasses: a. Excludes: b.')).toBe(false);
  });
});

describe('Accept', () => {
  it('is on for a proposed fix', () => expect(gate()).toEqual({ on: true, offReason: null }));
  it('is off, with the reason, when something is wrong', () => {
    expect(gate({ state: { item: fix, current: { label: 'x', description: 'y' } } }).offReason).toContain('changed after the proposal');
    expect(gate({ otherUnsaved: true }).offReason).toContain('unsaved changes elsewhere');
    expect(gate({ supersededBy: 'saf-desires-999' }).offReason).toContain('replaced by another one');
    expect(gate({ text: { label: 'x', description: 'one line' } }).offReason).toContain('three lines');
  });
  it('is off without a warning when nothing would change, and on for a new idea alone', () => {
    expect(gate({ text: current })).toEqual({ on: false, offReason: null });
    expect(gate({ text: current, addsNewIdea: true }).on).toBe(true);
  });
  it('says what it will do', () => {
    expect([acceptLabel(true, 0), acceptLabel(true, 1), acceptLabel(false, 1)]).toEqual(['Accept', 'Accept and add 1 new idea', 'Add 1 new idea']);
  });
});

describe('wordDiff', () => {
  it('marks the changed words on each side and rebuilds both texts', () => {
    const d = wordDiff('risky school systems are tested', 'risky systems are always tested');
    expect(d.before.filter(p => p.changed).map(p => p.text.trim())).toEqual(['school']);
    expect(d.after.filter(p => p.changed).map(p => p.text.trim())).toEqual(['always']);
    expect(d.after.map(p => p.text).join('')).toBe('risky systems are always tested');
  });
});

describe('newIdeasLeftOut (t/3643)', () => {
  const idea = { label: 'n', description: 'd' };
  const two = { ...open, item: { ...open.item, new_ideas: [{ ...idea, from_wording: null }, { ...idea, from_wording: null }] } as IdeaState['item'] };
  const ticked = (...on: number[]) => Object.fromEntries(on.map(i => [i, { ticked: true, text: idea }]));
  const left = (state: IdeaState, typed = {}, text = proposal) => newIdeasLeftOut(state, typed, text);

  it('counts the unticked ones: none ticked, some, all', () => {
    expect(left(two)).toBe(2);
    expect(left(two, ticked(0))).toBe(1);
    expect(left(two, ticked(0, 1))).toBe(0);
  });

  it('does not count one an earlier Accept added', () => {
    const undone: IdeaState = { ...two, decision: { state: 'undone', at: '', edited_by_person: false, new_ideas: [{ id: 'saf-desires-999', index: 0, ...idea }] } };
    expect(left(undone)).toBe(1);
  });

  it('says nothing when the text is left as it is', () => {
    expect(left(two, {}, open.current!)).toBe(0);
  });

  it('does not fault the form of an idea left as it is', () => {
    const flat = { label: 'Flat', description: 'one line' };
    expect(gate({ state: { ...open, current: flat, item: { ...open.item, current_hash: reviewTextHash(flat.label, flat.description) } as IdeaState['item'] }, text: flat }).offReason).toBeNull();
  });
});
