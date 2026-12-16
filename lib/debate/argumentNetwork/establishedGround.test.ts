// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2343 (Comp-Linguist p/183#234): the established-ground rules, deterministic.
import { describe, it, expect } from 'vitest';
import { findEstablishedGround, formatEstablishedGround, groundLabel } from './establishedGround.js';

const n = (id: string, speaker: string, text = `Point ${id}, in more detail`) => ({ id, speaker, text });
const sup = (source: string, target: string) => ({ source, target, type: 'supports' });
const att = (source: string, target: string) => ({ source, target, type: 'attacks' });

describe('findEstablishedGround', () => {
  it('a point one camp supports besides its stater is ground; the stater alone is not', () => {
    const nodes = [n('AN-1', 'safetyist', 'The independent body that can stop the clock'), n('AN-2', 'skeptic'), n('AN-3', 'safetyist')];
    const g = findEstablishedGround(nodes, [sup('AN-2', 'AN-1')]);
    expect(g.points.map(p => p.id)).toEqual(['AN-1']);
    expect(g.points[0].camps).toEqual(['safetyist', 'skeptic']);
    expect(findEstablishedGround(nodes, [sup('AN-3', 'AN-1')]).points).toEqual([]);   // the same camp supporting itself is not ground
  });
  it('a later attack on it removes it; an earlier one does not', () => {
    const nodes = [n('AN-1', 'safetyist'), n('AN-2', 'skeptic'), n('AN-3', 'accelerationist'), n('AN-4', 'accelerationist')];
    expect(findEstablishedGround(nodes, [sup('AN-2', 'AN-1'), att('AN-4', 'AN-1')]).points).toEqual([]);
    expect(findEstablishedGround(nodes, [att('AN-2', 'AN-1'), sup('AN-3', 'AN-1')]).points.map(p => p.id)).toEqual(['AN-1']);
  });
  it('orders by more camps first, then most recent, and reports what the limit dropped', () => {
    const nodes = [n('AN-1', 'safetyist', 'Alpha'), n('AN-2', 'safetyist', 'Beta'), n('AN-3', 'safetyist', 'Gamma'), n('AN-4', 'skeptic'), n('AN-5', 'accelerationist'), n('AN-6', 'skeptic')];
    const edges = [sup('AN-4', 'AN-1'), sup('AN-5', 'AN-1'), sup('AN-6', 'AN-2'), sup('AN-4', 'AN-3')];
    const g = findEstablishedGround(nodes, edges, 2);
    expect(g.points.map(p => p.id)).toEqual(['AN-1', 'AN-2']);   // 3 camps first; then the more recent support (AN-6) before AN-4
    expect(g.dropped).toBe(1);
  });
  it('ignores revoice and other edge types', () => {
    expect(findEstablishedGround([n('AN-1', 'safetyist'), n('AN-2', 'skeptic')], [{ source: 'AN-2', target: 'AN-1', type: 'revoice_of' }]).points).toEqual([]);
  });
});

describe('labels', () => {
  it('cuts at the first clause or 8 words and keeps no id', () => {
    expect(groundLabel('The independent body that can stop the clock, and then some')).toBe('The independent body that can stop the clock');
    expect(groundLabel('One two three four five six seven eight nine ten')).toBe('One two three four five six seven eight');
    // the cut never leaves a stop word at the end
    expect(groundLabel('The independent body that can stop the clock and the arbiter')).toBe('The independent body that can stop the clock');
    expect(groundLabel('An independent body that can stop the')).toBe('An independent body that can stop');
    expect(groundLabel('The')).toBe('The');
  });
  it('makes a clashing label unique with a suffix', () => {
    const nodes = [n('AN-1', 'safetyist', 'Same words'), n('AN-2', 'safetyist', 'Same words'), n('AN-3', 'skeptic')];
    const g = findEstablishedGround(nodes, [sup('AN-3', 'AN-1'), sup('AN-3', 'AN-2')]);
    expect(g.points.map(p => p.label).sort()).toEqual(['Same words', 'Same words (2)']);
  });
});

describe('formatEstablishedGround', () => {
  it('is empty with no ground, else the heading, the reopen clause and each point with its camps, with no node id', () => {
    expect(formatEstablishedGround({ points: [], dropped: 0 })).toBe('');
    const text = formatEstablishedGround(findEstablishedGround([n('AN-1', 'safetyist', 'The stopped clock'), n('AN-2', 'skeptic')], [sup('AN-2', 'AN-1')]));
    expect(text).toContain('GROUND SEVERAL CAMPS HAVE ACCEPTED SO FAR');
    expect(text).toContain('Refer to these points by their labels in a clause');
    expect(text).toContain('You may reopen a point only by saying what changed.');
    expect(text).toContain('- The stopped clock (');
    expect(text).not.toMatch(/AN-\d/);
  });
});
