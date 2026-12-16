// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2330 (t/2328 B): a rebuttal turn's brief carries facts whose document DISPUTES a node the opponent's last statement rests on. Deterministic (the stored doc_position), no model call.
import { describe, it, expect } from 'vitest';
import { retrieveSourceEvidence, pickContradictingFacts, DEFAULT_CONTRADICTING_FACTS, type SourceEvidenceIndex, type SourceFact } from './evidenceFromSummaries.js';

const MINE = 'acc-beliefs-001';
const THEIRS = 'saf-beliefs-001';
const OTHER = 'saf-desires-002';
const f = (n: number, claim: string, position: string | undefined, specificity = 'precise'): SourceFact => ({ claim, label: `F${n}`, doc_id: `doc-${n}`, specificity, ...(position ? { doc_position: position } : {}) });
const INDEX: SourceEvidenceIndex = {
  [MINE]: { facts: [f(1, 'Open-weight releases cut inference prices by eighty percent', 'supports'), f(2, 'Training compute doubled every six months', 'supports')], keyPoints: [] },
  [THEIRS]: { facts: [f(3, 'Frontier labs reported eleven serious misuse incidents in 2024', 'disputes', 'qualified'), f(4, 'Audits of open releases found no uplift for novices', 'supports'), f(5, 'Red teams elicited weapons advice from a released model', 'disputes', 'precise')], keyPoints: [] },
  [OTHER]: { facts: [f(6, 'Incident reporting is voluntary and incomplete', 'disputes', 'vague')], keyPoints: [] },
};
const labels = (r: { facts: SourceFact[] }) => r.facts.map(x => x.label);

describe('pickContradictingFacts', () => {
  it('takes only disputes facts of the opponent nodes, the most specific first', () => {
    expect(pickContradictingFacts([THEIRS, OTHER], INDEX, 5, [], null).map(x => x.label)).toEqual(['F5', 'F3', 'F6']);
  });
  it('honours the maximum, and 0 means none', () => {
    expect(pickContradictingFacts([THEIRS], INDEX, 1, [], null).map(x => x.label)).toEqual(['F5']);
    expect(pickContradictingFacts([THEIRS], INDEX, 0, [], null)).toEqual([]);
  });
  it('leaves out a fact already selected (same document and claim) and a node listed twice', () => {
    const already = [INDEX[THEIRS].facts[2]];
    expect(pickContradictingFacts([THEIRS, THEIRS], INDEX, 5, already, null).map(x => x.label)).toEqual(['F3']);
  });
  it('among equally specific facts, the one about the plan argument comes first, then stored order', () => {
    const idx: SourceEvidenceIndex = { [THEIRS]: { facts: [f(1, 'unrelated disputed measurement', 'disputes'), f(2, 'incident reporting is voluntary', 'disputes')], keyPoints: [] } };
    expect(pickContradictingFacts([THEIRS], idx, 1, [], new Set(['incident', 'reporting'])).map(x => x.label)).toEqual(['F2']);
    expect(pickContradictingFacts([THEIRS], idx, 2, [], null).map(x => x.label)).toEqual(['F1', 'F2']);
  });
  it('an unknown node gives nothing', () => {
    expect(pickContradictingFacts(['zzz-001'], INDEX, 3, [], null)).toEqual([]);
  });
});

describe('retrieveSourceEvidence with an opponent', () => {
  it('without opponent nodes nothing changes and `contradicting` is empty', () => {
    const base = retrieveSourceEvidence([MINE], 'accelerationist', INDEX, 3, 0);
    expect(base.contradicting).toEqual([]);
    expect(base.formattedBlock).not.toContain('cut against');
  });
  it('the default is off at this level (maxContradicting 0): opponent nodes alone add nothing', () => {
    const r = retrieveSourceEvidence([MINE], 'accelerationist', INDEX, 3, 0, undefined, { opponentNodeIds: [THEIRS] });
    expect(r.contradicting).toEqual([]);
  });
  it('adds the contradicting facts after the selected ones, under their own heading, numbered on', () => {
    const r = retrieveSourceEvidence([MINE], 'accelerationist', INDEX, 3, 0, undefined, { opponentNodeIds: [THEIRS], maxContradicting: DEFAULT_CONTRADICTING_FACTS });
    expect(labels(r)).toEqual(['F1', 'F2', 'F5']);
    expect(r.contradicting.map(x => x.label)).toEqual(['F5']);
    const block = r.formattedBlock;
    expect(block).toContain("Facts from the corpus that cut against the opponent's last claim");
    expect(block.indexOf('[2]')).toBeLessThan(block.indexOf("cut against"));
    expect(block.indexOf('[3] "Red teams')).toBeGreaterThan(block.indexOf("cut against"));
    expect(block).toContain('[disputes]');
  });
  it('the brief says plainly that it is a document-level stance, not a verdict on the exact words', () => {
    const r = retrieveSourceEvidence([MINE], 'accelerationist', INDEX, 3, 0, undefined, { opponentNodeIds: [THEIRS], maxContradicting: 1 });
    expect(r.formattedBlock).toContain("not as a verdict on the opponent's exact words");
  });
  it('a fact the debater already has is not offered twice', () => {
    const r = retrieveSourceEvidence([THEIRS], 'accelerationist', INDEX, 5, 0, undefined, { opponentNodeIds: [THEIRS], maxContradicting: 2 });
    expect(r.contradicting).toEqual([]);
    expect(labels(r).filter(l => l === 'F5')).toHaveLength(1);
  });
  it('the default count is 1', () => {
    expect(DEFAULT_CONTRADICTING_FACTS).toBe(1);
  });
});
