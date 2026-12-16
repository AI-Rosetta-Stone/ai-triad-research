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
  // Real points from debate 220842bf and from Comp-Linguist's pilot output (p/183#244): each label names the point's content, none is an opener or ends mid-sentence.
  it.each([["That urgency is right, but it runs in both directions. The clock is also running for the patient waiting on a faster diagnosis, and for the hospital whose IT team is short of hands.","urgency right runs directions"],["A firm that drags its feet on owed data only stops its own clock, so stalling costs the staller.","firm drags feet owed data"],["Members serve staggered six-year terms, nominated by a mixed panel and confirmed by the legislature, removable only for cause.","Members serve staggered six-year terms"],["If the agency adds items after review starts, that delay counts against the agency.","agency adds items review starts"],["In empirical practice, independent audits catch more flaws than internal reviews do.","empirical practice independent audits catch"],["Recent copyright lawsuits against foundational model developers demonstrate that licensing is unsettled.","Recent copyright lawsuits foundational model"],["Replacing human judgment with unverified algorithmic speed removes accountability.","Replacing human judgment unverified algorithmic"]] as [string, string][])('%s', (text, label) => { expect(groundLabel(text)).toBe(label); });
  it('is at most 5 words, has no function word and no node id, and never names nothing', () => {
    for (const [text] of [["That urgency is right, but it runs in both directions. The clock is also running for the patient waiting on a faster diagnosis, and for the hospital whose IT team is short of hands.","urgency right runs directions"],["A firm that drags its feet on owed data only stops its own clock, so stalling costs the staller.","firm drags feet owed data"],["Members serve staggered six-year terms, nominated by a mixed panel and confirmed by the legislature, removable only for cause.","Members serve staggered six-year terms"],["If the agency adds items after review starts, that delay counts against the agency.","agency adds items review starts"],["In empirical practice, independent audits catch more flaws than internal reviews do.","empirical practice independent audits catch"],["Recent copyright lawsuits against foundational model developers demonstrate that licensing is unsettled.","Recent copyright lawsuits foundational model"],["Replacing human judgment with unverified algorithmic speed removes accountability.","Replacing human judgment unverified algorithmic"]] as [string, string][]) {
      const label = groundLabel(text);
      expect(label.split(' ').length).toBeLessThanOrEqual(5);
      expect(label).not.toMatch(/\b(that|this|with|from|into|which|their|there)\b/i);
      expect(label).not.toMatch(/AN-d/);
      expect(label.length).toBeGreaterThan(10);
    }
  });
  it('reads the second sentence when the first has under 2 content words, and is empty with no content word', () => {
    expect(groundLabel('Clocks. The clock keeps running during review.')).toBe('Clocks clock keeps running review');
    expect(groundLabel('Yes. No. Is it?')).toBe('');
  });
  it('makes a clashing label unique with a suffix', () => {
    const nodes = [n('AN-1', 'safetyist', 'Stopped clock review'), n('AN-2', 'safetyist', 'Stopped clock review'), n('AN-3', 'skeptic')];
    const g = findEstablishedGround(nodes, [sup('AN-3', 'AN-1'), sup('AN-3', 'AN-2')]);
    expect(g.points.map(p => p.label).sort()).toEqual(['Stopped clock review', 'Stopped clock review (2)']);
  });
});

describe('formatEstablishedGround', () => {
  it('is empty with no ground, else the heading, the reopen clause and each point with its camps, with no node id', () => {
    expect(formatEstablishedGround({ points: [], dropped: 0 })).toBe('');
    const text = formatEstablishedGround(findEstablishedGround([n('AN-1', 'safetyist', 'The stopped clock halts review'), n('AN-2', 'skeptic')], [sup('AN-2', 'AN-1')]));
    expect(text).toContain('GROUND SEVERAL CAMPS HAVE ACCEPTED SO FAR');
    expect(text).toContain('Each line gives a few key words that mark a point; refer to the point in your own words, using those words as a handle.');
    expect(text).not.toContain('by their labels');
    expect(text).toContain('You may reopen a point only by saying what changed.');
    expect(text).toContain('- stopped clock halts review (');
    expect(text).not.toMatch(/AN-\d/);
  });
});

describe('short words that carry a point (Comp-Linguist p/183#246)', () => {
  it('keeps acronyms and a few short nouns: a point about AI law loses neither', () => {
    expect(groundLabel('The AI law bans unlicensed training.')).toBe('AI law bans unlicensed training');
    expect(groundLabel('EU tax rules cap GPU exports.')).toBe('EU tax rules cap GPU');   // 5 words
  });
  it('does not keep short function words, even in capitals', () => {
    expect(groundLabel('THE FIRM AND THE AGENCY ARE bound')).toBe('FIRM AGENCY bound');
  });
});
