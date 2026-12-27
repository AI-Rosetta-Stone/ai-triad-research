// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import {
  computeTestingFigures,
  readTestingFigures,
  refreshTestingFigures,
  saveUnappliedSuggestion,
  standingPoints,
  testingFiguresAreStale,
  UNAPPLIED_SUGGESTIONS_CAP,
} from './testingFigures.js';
import type { DebateTestedEntry, DebateTestedRecord, PovNode, TextHistoryEntry, UnappliedSuggestion } from './taxonomyTypes.js';

const NOW = new Date('2026-12-27T12:00:00Z');

function entry(date: string, over: Partial<DebateTestedEntry> = {}, attack: number | null = null): DebateTestedEntry {
  return {
    debate_id: `d-${date}`,
    date,
    pipeline_version: 'test',
    verdict: 'cited',
    strongest_attack_encountered: attack === null ? null : { claim_id: 'AN-1', strength: attack, scheme: 'rebut', challenger_camp: 'skeptic' },
    claim_outcomes: { thrived: 0, survived: 0, died: 0 },
    concession: null,
    ...over,
  };
}

function node(record: DebateTestedEntry[] = [], history: TextHistoryEntry[] = [], description = 'text'): PovNode {
  const tested: DebateTestedRecord = {
    tier: 'contested', sort_key: 0, engagements: record.length, challenges: 0, held: 0, weakened: 0,
    revisions: [], last_tested: '2026-10-01', description_hash: '', record,
  };
  return {
    id: 'saf-beliefs-001', category: 'Beliefs', label: 'l', description,
    description_history: history, graph_attributes: { debate_tested: tested },
  } as unknown as PovNode;
}

const change = (date: string, source: TextHistoryEntry['source']): TextHistoryEntry => ({ date, value: 'text', source });

describe('computeTestingFigures', () => {
  it('puts each entry in exactly one of the three counts', () => {
    const figures = computeTestingFigures(node([
      entry('2026-01-01'),
      entry('2026-01-02', { verdict: 'held' }, 0.5),
      entry('2026-01-03', { verdict: 'open' }, 0.9),
      entry('2026-01-04', { verdict: 'refined' }, 0.2),
      entry('2026-01-05', { verdict: 'weakened' }, 0.9),
      entry('2026-01-06', { verdict: 'cited', basis: 'not_recorded' } as Partial<DebateTestedEntry>, 0.9),
    ]), NOW);

    expect(figures.whole_life).toEqual({ used_unchallenged: 3, challenged: 2, weakened: 1 });
    expect(figures.current_wording).toEqual({ since: null, ...figures.whole_life });
    expect(figures.entries_counted).toBe(6);
  });

  it('counts the current wording only from the day after its last change', () => {
    const figures = computeTestingFigures(node(
      [entry('2026-03-01', {}, 0.8), entry('2026-05-01', {}, 0.8), entry('2026-05-02', {}, 0.8)],
      [change('2026-01-01', 'initial'), change('2026-05-01', 'debate_reflection'), change('2026-02-01', 'interactive')],
    ), NOW);

    expect(figures.current_wording).toEqual({ since: '2026-05-01', used_unchallenged: 0, challenged: 1, weakened: 0 });
    expect(figures.whole_life.challenged).toBe(3);
    expect(figures.reflection_rewrite_dates).toEqual(['2026-05-01']);
    expect(figures.standing_points).toBe(1);
  });

  it('keeps the count through a change that was compared and dropped nothing', () => {
    const figures = computeTestingFigures(node(
      [entry('2026-03-01', {}, 0.8)],
      [{ ...change('2026-05-01', 'debate_reflection'), scope_lost: false }],
    ), NOW);

    expect(figures.current_wording).toMatchObject({ since: null, challenged: 1 });
    expect(figures.reflection_rewrite_dates).toEqual(['2026-05-01']);
  });

  it('never lets standing go below zero', () => {
    expect(standingPoints({ used_unchallenged: 0, challenged: 0, weakened: 4 })).toBe(0);
    expect(standingPoints({ used_unchallenged: 4, challenged: 6, weakened: 0 })).toBe(3);
  });
});

describe('stored figures', () => {
  it('stores once and keeps the stamp while nothing else changes', () => {
    const idea = node([entry('2026-03-01')]);
    expect(refreshTestingFigures(idea, NOW)).toBe(true);
    expect(refreshTestingFigures(idea, new Date('2027-01-01T00:00:00Z'))).toBe(false);
    expect(idea.graph_attributes!.testing_figures!.computed_at).toBe(NOW.toISOString());
  });

  it.each([
    ['the formula version', (n: PovNode) => { n.graph_attributes!.testing_figures!.formula_version = 0; }],
    ['a new record entry', (n: PovNode) => { n.graph_attributes!.debate_tested!.record.push(entry('2026-04-01')); }],
    ['the description', (n: PovNode) => { n.description = 'other text'; }],
  ])('are stale after a change to %s, and a reader computes them again', (_name, mutate) => {
    const idea = node([entry('2026-03-01')]);
    refreshTestingFigures(idea, NOW);
    expect(testingFiguresAreStale(idea)).toBe(false);
    mutate(idea);
    expect(testingFiguresAreStale(idea)).toBe(true);
    expect(readTestingFigures(idea, NOW)).toEqual(computeTestingFigures(idea, NOW));
  });

  it('handles an idea that was never tested', () => {
    const idea = { id: 'x', category: 'Beliefs', description: 'd' } as unknown as PovNode;
    expect(readTestingFigures(idea, NOW)).toMatchObject({ entries_counted: 0, standing_points: 0 });
  });
});

describe('saveUnappliedSuggestion', () => {
  const suggestion = (debate_id: string, reason = 'r'): UnappliedSuggestion => ({
    date: '2026-12-27', debate_id, change_kind: 'reword', strength: null, reason, proposed_description: 'p',
  });

  it('keeps one per debate and only the newest up to the cap', () => {
    const idea = node();
    for (let i = 0; i < UNAPPLIED_SUGGESTIONS_CAP + 2; i++) saveUnappliedSuggestion(idea, suggestion(`d${i}`));
    saveUnappliedSuggestion(idea, suggestion('d5', 'second run'));

    const saved = idea.graph_attributes!.unapplied_suggestions!;
    expect(saved).toHaveLength(UNAPPLIED_SUGGESTIONS_CAP);
    expect(saved[0].debate_id).toBe('d2');
    expect(saved.at(-1)).toMatchObject({ debate_id: 'd5', reason: 'second run' });
    expect(saved.filter(s => s.debate_id === 'd5')).toHaveLength(1);
  });
});
