// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { entrySpans } from './editWeighing.js';
import { applyIdeaChanges, splitIdeaEdit, type IdeaChange, type IdeaText } from './ideaChanges.js';

const text = (description: string, label = 'Staged Testing'): IdeaText => ({ label, description });
const CURRENT = text('A Belief within safetyist discourse that release should follow testing.\n'
  + 'Encompasses: red-team exercises, staged rollout (small, then wide), incident reporting.\n'
  + 'Excludes: voluntary pledges, market pressure.');
const PROPOSED = text('A Belief within safetyist discourse that release should follow testing.\n'
  + 'Encompasses: red-team exercises, incident reporting, third-party audits, liability insurance.\n'
  + 'Excludes: voluntary pledges, market pressure.');

const changesOf = (current: IdeaText, proposed: IdeaText): IdeaChange[] => splitIdeaEdit(current, proposed).changes;
const apply = (current: IdeaText, proposed: IdeaText, pick: (c: IdeaChange) => boolean) => {
  const result = applyIdeaChanges(current, proposed, changesOf(current, proposed).filter(pick).map(c => c.id));
  if (!result.applied) throw new Error(`refused: ${result.refused.join()}`);
  return result;
};

describe('splitIdeaEdit and applyIdeaChanges (t/3601)', () => {
  it('ticking only the two additions gives the old text plus those two', () => {
    const r = apply(CURRENT, PROPOSED, c => c.kind === 'entry_added');
    expect(r.text.description).toBe(CURRENT.description.replace('incident reporting.', 'incident reporting, third-party audits, liability insurance.'));
    expect(r.left_out.map(c => [c.kind, c.old])).toEqual([['entry_removed', 'staged rollout (small, then wide)']]);
  });

  it('ticking nothing gives exactly the old text', () => {
    expect(apply(CURRENT, PROPOSED, () => false).text).toEqual(CURRENT);
  });

  it('ticking everything gives the proposed entries, label and first sentence', () => {
    const proposed = text('A Belief within safetyist discourse that release should wait for testing.\n'
      + 'Encompasses: liability insurance, incident reporting.\nExcludes: self-certification.', 'Testing First');
    const r = apply(CURRENT, proposed, () => true);
    expect(r.text.label).toBe('Testing First');
    expect(r.text.description.split('\n')[0]).toBe(proposed.description.split('\n')[0]);
    for (const list of ['Encompasses', 'Excludes'] as const) {
      expect(entrySpans(r.text.description, list).map(e => e.text).sort()).toEqual(entrySpans(proposed.description, list).map(e => e.text).sort());
    }
  });

  it('does not split an entry at a comma inside brackets or quotes', () => {
    const d = 'x. Encompasses: a (b, c), the "d, e" test, \u201cf, g\u201d, the \'h, i\' rule, the debater\'s own point, and j.';
    expect(entrySpans(d, 'Encompasses').map(e => e.text)).toEqual(['a (b, c)', 'the "d, e" test', '\u201cf, g\u201d', "the 'h, i' rule", "the debater's own point", 'j']);
  });

  it('adds a missing Excludes line, and drops a line whose last entry goes', () => {
    const bare = text('A claim.\nEncompasses: a.');
    const full = text('A claim.\nEncompasses: a.\nExcludes: b.');
    expect(apply(bare, full, () => true).text.description).toBe(full.description);
    expect(apply(full, bare, () => true).text.description).toBe(bare.description);
  });

  it('keeps a one-line description on one line', () => {
    const one = text('A claim. Encompasses: alpha, beta. Excludes: gamma.');
    const next = text('A claim. Encompasses: beta, delta. Excludes: gamma.');
    expect(apply(one, next, () => true).text.description).toBe('A claim. Encompasses: beta, delta. Excludes: gamma.');
  });

  it('refuses a change that no longer fits, and applies nothing', () => {
    const ids = changesOf(CURRENT, PROPOSED).map(c => c.id);
    const moved = text(CURRENT.description.replace('staged rollout (small, then wide), ', ''));
    const r = applyIdeaChanges(moved, PROPOSED, ids);
    expect(r).toEqual({ applied: false, refused: [changesOf(CURRENT, PROPOSED).find(c => c.kind === 'entry_removed')!.id] });
  });

  it('says it cannot pick from a text that is not in the form', () => {
    expect(splitIdeaEdit(text('Just a sentence.'), PROPOSED)).toEqual({ pickable: false, reason: 'current_form', changes: [] });
    expect(splitIdeaEdit(CURRENT, text(`${PROPOSED.description}\nQualified by: x.`))).toMatchObject({ pickable: false, reason: 'proposed_form' });
    expect(applyIdeaChanges(text('Just a sentence.'), PROPOSED, ['x'])).toEqual({ applied: false, refused: ['x'] });
  });

  it('makes a clear rewording one pair, and marks an unsure one on both sides', () => {
    const now = text('A claim.\nEncompasses: mandatory incident reporting, safety audits.');
    const next = text('A claim.\nEncompasses: mandatory reporting of incidents, safety research.');
    const changes = changesOf(now, next);
    expect(changes.filter(c => c.kind === 'entry_reworded').map(c => [c.old, c.new])).toEqual([['mandatory incident reporting', 'mandatory reporting of incidents']]);
    const [gone] = changes.filter(c => c.kind === 'entry_removed');
    const [came] = changes.filter(c => c.kind === 'entry_added');
    expect([gone.may_be_same_as, came.may_be_same_as]).toEqual([[came.id], [gone.id]]);
  });

  it('keeps a space when a one-line idea loses a whole list (t/3602)', () => {
    const now = text('A claim. Encompasses: alpha. Excludes: beta.');
    const next = text('A claim. Encompasses: gamma. Excludes: beta.');
    expect(apply(now, next, c => c.kind === 'entry_removed').text.description).toBe('A claim. Excludes: beta.');
  });

  it('joins a clause to its entry, so it is not ticked alone (t/3603)', () => {
    const now = text('A claim.\nEncompasses: audits.\nExcludes: licensing, which other items cover, pledges.');
    const next = text('A claim.\nEncompasses: audits.\nExcludes: pledges.');
    expect(changesOf(now, next).map(c => [c.kind, c.old])).toEqual([['entry_removed', 'licensing, which other items cover']]);
    expect(apply(now, next, () => true).text.description).toBe(next.description);
  });

  it('offers a list with a series inside an entry as one change (t/3603)', () => {
    const now = text('A claim.\nEncompasses: tests of speed, power, and reach of models, audits.\nExcludes: pledges.');
    const next = text('A claim.\nEncompasses: model tests, audits.\nExcludes: pledges.');
    const [only, ...others] = changesOf(now, next);
    expect([only.kind, only.list, only.old, only.new, others]).toEqual(['list_replaced', 'Encompasses', 'tests of speed, power, and reach of models, audits.', 'model tests, audits.', []]);
    expect(apply(now, next, () => true).text.description).toBe(next.description);
    expect(apply(now, next, () => false).text).toEqual(now);
  });

  it('marks an addition that may hold part of a reworded pair (t/3603)', () => {
    const now = text('A claim.\nEncompasses: mandatory incident reporting or public registers.');
    const next = text('A claim.\nEncompasses: mandatory incident reporting, public registers.');
    const changes = changesOf(now, next);
    const pair = changes.find(c => c.kind === 'entry_reworded')!;
    const added = changes.find(c => c.kind === 'entry_added')!;
    expect([pair.may_be_same_as, added.may_be_same_as]).toEqual([[added.id], [pair.id]]);
  });

  it('shows what a new first sentence drops', () => {
    const next = text(CURRENT.description.replace('release should follow testing', 'release should follow review'));
    expect(changesOf(CURRENT, next)).toEqual([expect.objectContaining({ kind: 'first_sentence', dropped: ['testing.'] })]);
  });
});
