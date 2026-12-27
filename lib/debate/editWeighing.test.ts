// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { compareScope, encompassesEntries, recentRewrites, weighEdit, type EmbedTexts, type ScopeComparison } from './editWeighing.js';
import type { DebateTestedEntry, PovNode, TextHistoryEntry } from './taxonomyTypes.js';

const NOW = new Date('2026-12-27T12:00:00Z');

const describe_ = (entries: string) => `An Intention within x.\nEncompasses: ${entries}.\nExcludes: other things.`;

/** Entries match only when they are the same word. */
const exactEmbed: EmbedTexts = async texts => {
  const seen = [...new Set(texts)];
  return texts.map(t => seen.map(s => (s === t ? 1 : 0)));
};

describe('encompassesEntries', () => {
  it('splits on commas and semicolons and stops at the Excludes line', () => {
    expect(encompassesEntries(describe_('alpha, beta; gamma, and delta'))).toEqual(['alpha', 'beta', 'gamma', 'delta']);
    expect(encompassesEntries('Encompasses: a, b Excludes: c')).toEqual(['a', 'b']);
    expect(encompassesEntries('A grouping idea with no list.')).toEqual([]);
  });
});

describe('compareScope', () => {
  // Entries that start with the same letter are made to match, so a test can say which are similar.
  const byLetter: EmbedTexts = async texts => texts.map(t => ['a', 'b', 'c', 'd'].map(l => (t.startsWith(l) ? 1 : 0)));

  it.each([
    ['a split', 'alpha, beta', 'alpha, apex, beta', [{ from: 'alpha', to: 'apex' }]],
    ['a merge', 'alpha, apex, beta', 'amber, beta', [{ from: 'alpha', to: 'amber' }, { from: 'apex', to: 'amber' }]],
  ])('shows %s as reworded, losing nothing', async (_what, before, after, reworded) => {
    expect(await compareScope(describe_(before), describe_(after), byLetter)).toMatchObject({ lost: [], added: [], reworded, size: 0 });
  });

  it('leaves no changed entry out of lost, added and reworded', async () => {
    const lists = ['alpha', 'apex', 'beta', 'bold', 'cedar', 'delta'];
    const subsets = Array.from({ length: 63 }, (_, n) => lists.filter((_e, i) => (n + 1) & (1 << i)));
    for (const before of subsets) {
      for (const after of subsets) {
        const scope = await compareScope(describe_(before.join(', ')), describe_(after.join(', ')), byLetter);
        if (!scope.checked) throw new Error('not compared');
        const shown = new Set([...scope.lost, ...scope.added, ...scope.reworded.flatMap(p => [p.from, p.to])]);
        const changed = [...before.filter(e => !after.includes(e)), ...after.filter(e => !before.includes(e))];
        expect(changed.filter(e => !shown.has(e))).toEqual([]);
      }
    }
  });

  it('lists a similarity match with different words as reworded, and does not count it as lost', async () => {
    // 'beta' and 'gamma' are made to match; 'Alpha' and 'alpha' differ only in case.
    const near: EmbedTexts = async texts => texts.map(t => (/beta|gamma/.test(t) ? [1, 0] : [0, 1]));
    expect(await compareScope(describe_('Alpha, beta'), describe_('alpha, gamma'), near))
      .toEqual({ checked: true, direction: 'unchanged', lost: [], added: [], reworded: [{ from: 'beta', to: 'gamma' }], size: 0 });
  });

  it.each([
    ['a, b, c', 'a, b, c', 'unchanged', 0],
    ['a, b', 'a, b, c', 'more_general', 0],
    ['a, b, c', 'a, b', 'more_specific', 1],
    ['a, b, c', 'x, y, c', 'replaced', 2],
    ['a, b', 'a, y', 'replaced', 1],
  ])('%s -> %s is %s, size %i', async (before, after, direction, size) => {
    expect(await compareScope(describe_(before), describe_(after), exactEmbed)).toMatchObject({ checked: true, direction, size });
  });

  it('says the scope was not checked when the old text has no list', async () => {
    expect(await compareScope('A grouping idea.', describe_('a'), exactEmbed)).toEqual({ checked: false });
  });

  it('counts every entry lost when the new text drops the list', async () => {
    expect(await compareScope(describe_('a, b'), 'Just a sentence.', exactEmbed)).toMatchObject({ lost: ['a', 'b'], size: 2 });
  });
});

/** An idea whose current wording was challenged `challenged` times, rewritten by reflection on the given days. */
function idea(challenged: number, rewrites: string[] = []): PovNode {
  const record: DebateTestedEntry[] = Array.from({ length: challenged }, (_, i) => ({
    debate_id: `d${i}`, date: '2026-12-26', pipeline_version: 't', verdict: 'held',
    strongest_attack_encountered: { claim_id: 'AN-1', strength: 0.8, scheme: 'rebut', challenger_camp: 'skeptic' },
    claim_outcomes: { thrived: 0, survived: 1, died: 0 }, concession: null,
  }));
  const description_history: TextHistoryEntry[] = rewrites.map(date => ({ date, value: 'v', source: 'debate_reflection' }));
  return { id: 'i', category: 'Beliefs', description: 'd', description_history, graph_attributes: { debate_tested: { record } } } as unknown as PovNode;
}

const scope = (size: 0 | 1 | 2): ScopeComparison => ({ checked: true, direction: 'unchanged', lost: [], added: [], reworded: [], size });

describe('weighEdit', () => {
  // The worked cases in Comp-Linguist's design: a standing of log2(1 + tests).
  it.each([
    ['slightly_improve', 15, 0, 'not_now', 4],
    ['slightly_improve', 0, 0, 'recommended', 0],
    ['slightly_improve', 1, 0, 'recommended', 1],
    ['slightly_improve', 3, 0, 'your_call', 2],
    ['missed_something', 7, 0, 'new_item', 3],
    ['partly_wrong', 15, 1, 'your_call', 5],
    ['partly_wrong', 0, 2, 'recommended', 2],
  ] as const)('%s against %i challenges, size %i: %s', (strength, challenged, size, advice, needed) => {
    expect(weighEdit(idea(challenged), strength, scope(size), NOW)).toMatchObject({ advice, needed });
  });

  it('adds at most two points for recent rewrites', () => {
    expect(recentRewrites(['2026-01-01', '2026-10-01', '2026-11-01', '2026-12-01'], NOW)).toBe(2);
    expect(recentRewrites(['2026-01-01'], NOW)).toBe(0);
    expect(weighEdit(idea(0, ['2026-12-10']), 'slightly_improve', scope(0), NOW)).toMatchObject({ recent_rewrites: 1, needed: 1 });
  });

  it('keeps an edit that loses most of the scope out of Approve All even when recommended', () => {
    expect(weighEdit(idea(0), 'wrong', scope(2), NOW)).toMatchObject({ advice: 'recommended', loses_most_scope: true, in_approve_all: false });
  });

  it('puts a recommended edit with its scope checked and kept in Approve All', () => {
    expect(weighEdit(idea(0), 'slightly_improve', scope(0), NOW)).toMatchObject({ advice: 'recommended', in_approve_all: true });
  });

  it('leaves an edit with no stated strength out of Approve All', () => {
    expect(weighEdit(idea(0), null, scope(0), NOW)).toMatchObject({ advice: 'not_weighed', points: null, in_approve_all: false });
  });

  it('never recommends an edit whose scope was not checked', () => {
    expect(weighEdit(idea(0), 'wrong', { checked: false }, NOW)).toMatchObject({ advice: 'your_call', scope_checked: false, in_approve_all: false });
    expect(weighEdit(idea(15), 'slightly_improve', { checked: false }, NOW)).toMatchObject({ advice: 'not_now', in_approve_all: false });
  });
});
