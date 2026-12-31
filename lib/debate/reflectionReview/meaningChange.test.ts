// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { checkMeaningChange, MEANING_CHANGE_SIMILARITY, type MeaningRule } from './meaningChange.js';

/** Two unit vectors whose cosine is `sim`, standing in for the local model. */
const embedAt = (sim: number) => vi.fn(async () => [[1, 0], [sim, Math.sqrt(1 - sim * sim)]]);
const nothing = { children: 0, sources: 0, links: 0 };
const some = { children: 0, sources: 2, links: 0 };
const withChildren = { children: 8, sources: 0, links: 0 };
const old = { label: 'Open weights', description: 'Releasing weights widens access.' };
const next = { label: 'Open weights', description: 'Releasing weights should require a licence.' };

// The 68 edits of t/3918: similarity of the stored vectors at data 0a3484fa^ and f87db0df. `title` is whether it changed.
const KNOWN: [string, number, { title: boolean; grouping?: boolean; children?: number }, MeaningRule[]][] = [
  ['skp-beliefs-215', 0.328, { title: true, grouping: true, children: 8 }, ['grouping', 'title', 'distance']],
  ['saf-intentions-210', 0.533, { title: true, grouping: true, children: 10 }, ['grouping', 'title', 'distance']],
  ['skp-intentions-082', 0.559, { title: true }, ['distance']],
  ['acc-intentions-090', 0.51, { title: true }, ['distance']],
  ['acc-beliefs-105', 0.475, { title: true }, ['distance']],
  ['acc-beliefs-078', 0.607, { title: true }, ['distance']],
  ['skp-intentions-169', 0.535, { title: true }, ['distance']],
  ['acc-beliefs-143', 0.629, { title: true }, ['distance']],
  // The known miss: a reversal in the same words, on an idea without smaller ideas.
  ['acc-intentions-143', 0.783, { title: true }, []],
  // Same meaning.
  ['saf-beliefs-210', 0.978, { title: false, children: 8 }, []],
  ['saf-beliefs-137', 0.916, { title: true }, []],
  // Same meaning, flagged anyway (the two false alarms).
  ['saf-beliefs-042', 0.466, { title: false }, ['distance']],
  ['acc-beliefs-070', 0.646, { title: false }, ['distance']],
];

describe('checkMeaningChange (t/3924)', () => {
  it.each(KNOWN)('%s at %s', async (_id, sim, edit, rules) => {
    const check = await checkMeaningChange(
      { label: old.label, description: edit.grouping ? 'A thematic pillar that groups beliefs.' : old.description },
      { label: edit.title ? 'Another title' : old.label, description: next.description },
      { children: edit.children ?? 0, sources: 1, links: 1 }, embedAt(sim), vi.fn());
    expect(check.rules).toEqual(rules);
  });

  it('does not warn when nothing is attached, however far the wording moved', async () => {
    const embed = embedAt(0.1);
    const check = await checkMeaningChange(old, { label: 'Another', description: next.description }, nothing, embed, vi.fn());
    expect(check.rules).toEqual([]);
    expect(embed).not.toHaveBeenCalled();
  });

  it('does not warn for something attached alone', async () => {
    expect((await checkMeaningChange(old, next, some, embedAt(MEANING_CHANGE_SIMILARITY + 0.01), vi.fn())).rules).toEqual([]);
  });

  it('counts links alone as something attached', async () => {
    const links = { children: 0, sources: 0, links: 3 };
    expect((await checkMeaningChange(old, next, links, embedAt(0.1), vi.fn())).rules).toEqual(['distance']);
  });

  it('warns below 0.65 and not at it', async () => {
    expect(MEANING_CHANGE_SIMILARITY).toBe(0.65);
    expect((await checkMeaningChange(old, next, some, embedAt(0.649), vi.fn())).rules).toEqual(['distance']);
    expect((await checkMeaningChange(old, next, some, embedAt(0.65), vi.fn())).rules).toEqual([]);
  });

  it('warns for a new title on an idea with smaller ideas, but not for capitals, spaces or punctuation', async () => {
    expect((await checkMeaningChange(old, { ...old, label: 'Licensed weights' }, withChildren, embedAt(1), vi.fn())).rules).toEqual(['title']);
    expect((await checkMeaningChange(old, { ...old, label: 'open  Weights.' }, withChildren, embedAt(1), vi.fn())).rules).toEqual([]);
    expect((await checkMeaningChange(old, { ...old, label: 'Licensed weights' }, some, embedAt(1), vi.fn())).rules).toEqual([]);
  });

  it('always warns when a grouping is rewritten, even to near-identical words', async () => {
    const grouping = { label: 'Audits', description: 'A thematic pillar for audits.' };
    const check = await checkMeaningChange(grouping, { ...grouping, description: 'A thematic pillar for ad audits.' }, some, embedAt(0.99), vi.fn());
    expect(check.rules).toEqual(['grouping']);
  });

  it('says it could not check when the comparison fails, and keeps what it knows without it', async () => {
    const onError = vi.fn();
    const broken = vi.fn(async () => { throw new Error('no model'); });
    expect(await checkMeaningChange(old, next, some, broken, onError)).toMatchObject({ rules: [], unchecked: true, similarity: null });
    expect(onError).toHaveBeenCalledOnce();
    expect((await checkMeaningChange(old, { ...next, label: 'Licences' }, withChildren, broken, onError)).rules).toEqual(['title']);
  });
});
