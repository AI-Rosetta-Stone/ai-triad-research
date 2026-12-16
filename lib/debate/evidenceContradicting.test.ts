// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2330 (t/2328 B): a rebuttal turn's brief carries facts whose document DISPUTES a node the opponent's last statement rests on. Deterministic (the stored doc_position), no model call.
import { describe, it, expect } from 'vitest';
import { retrieveSourceEvidence, pickContradictingFacts, pickOpposingKeyPoints, DEFAULT_CONTRADICTING_FACTS, type SourceEvidenceIndex, type SourceFact, type SourceKeyPoint } from './evidenceFromSummaries.js';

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
    expect(base.formattedBlock).not.toContain('filed against');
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
    expect(block).toContain("Facts from the corpus filed against the node the opponent's last claim rests on");
    expect(block.indexOf('[2]')).toBeLessThan(block.indexOf("filed against"));
    expect(block.indexOf('[3] "Red teams')).toBeGreaterThan(block.indexOf("filed against"));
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

// ── the key-point path (the one that fires on today's index: no fact carries doc_position) ──

const kpt = (n: number, stance: string, point: string): SourceKeyPoint => ({ stance, pov: 'safetyist', point, verbatim: `v${n}`, doc_id: `kdoc-${n}` });
const KPI: SourceEvidenceIndex = {
  [MINE]: { facts: [f(1, 'Open-weight releases cut inference prices by eighty percent', 'supports')], keyPoints: [kpt(10, 'aligned', 'Openness speeds diffusion of safety tooling')] },
  [THEIRS]: { facts: [f(3, 'Frontier labs reported eleven misuse incidents', undefined)], keyPoints: [
    kpt(1, 'aligned', 'Staged release lets labs learn'), kpt(2, 'opposed', 'Release pipelines skip independent audit'), kpt(3, 'strongly_opposed', 'A released model gave weapons uplift in red teaming'),
    kpt(4, 'neutral', 'Reporting practice varies'), kpt(5, 'not_applicable', 'Unrelated'), kpt(6, 'opposed', 'Incident reporting is voluntary and incomplete'),
  ] },
};
const pts = (r: { keyPoints: SourceKeyPoint[] }) => r.keyPoints.map(k => k.doc_id);

describe('pickOpposingKeyPoints', () => {
  it('only opposed and strongly_opposed, the strongly opposed first, then the plan-relevant, then stored order', () => {
    expect(pickOpposingKeyPoints([THEIRS], KPI, 5, [], null).map(k => k.doc_id)).toEqual(['kdoc-3', 'kdoc-2', 'kdoc-6']);
    expect(pickOpposingKeyPoints([THEIRS], KPI, 5, [], new Set(['incident', 'reporting'])).map(k => k.doc_id)).toEqual(['kdoc-3', 'kdoc-6', 'kdoc-2']);
  });
  it('honours the maximum (0 and negative mean none), skips ones already selected and a node listed twice', () => {
    expect(pickOpposingKeyPoints([THEIRS], KPI, 1, [], null).map(k => k.doc_id)).toEqual(['kdoc-3']);
    expect(pickOpposingKeyPoints([THEIRS], KPI, 0, [], null)).toEqual([]);
    expect(pickOpposingKeyPoints([THEIRS], KPI, -1, [], null)).toEqual([]);
    expect(pickOpposingKeyPoints([THEIRS, THEIRS], KPI, 5, [KPI[THEIRS].keyPoints[2]], null).map(k => k.doc_id)).toEqual(['kdoc-2', 'kdoc-6']);
    expect(pickOpposingKeyPoints(['zzz-001'], KPI, 3, [], null)).toEqual([]);
  });
});

describe('retrieveSourceEvidence: the opposing key point (today\'s index has no fact stance)', () => {
  it('with one slot and no disputing fact, the strongest opposing key point is added under its own heading, after the own key points', () => {
    const r = retrieveSourceEvidence([MINE], 'accelerationist', KPI, 3, 2, undefined, { opponentNodeIds: [THEIRS], maxContradicting: 1 });
    expect(r.contradicting).toEqual([]);
    expect(r.contradictingKeyPoints.map(k => k.doc_id)).toEqual(['kdoc-3']);
    expect(pts(r)).toEqual(['kdoc-10', 'kdoc-3']);
    const b = r.formattedBlock;
    expect(b).toContain("Source analysis filed against the node the opponent's last claim rests on (the document opposes that point; the summary is a reading and the quote is the evidence; use one to answer the claim, not as a verdict on the opponent's exact words):");
    expect(b).not.toMatch(/refute|disprove|contradict(?!ing_count)/i); // CL p/183#217: the wording never claims a verdict
    expect(b.indexOf('Source document analysis:')).toBeLessThan(b.indexOf('Source analysis filed against'));
    expect(b.indexOf('Source analysis filed against')).toBeLessThan(b.indexOf('A released model gave weapons uplift'));
    expect(b).toContain('(safetyist, strongly_opposed)');
  });
  it('the slots are shared: a disputing fact takes the single slot, so no key point is added', () => {
    const idx: SourceEvidenceIndex = { ...KPI, [THEIRS]: { ...KPI[THEIRS], facts: [f(5, 'Red teams elicited weapons advice', 'disputes')] } };
    const r = retrieveSourceEvidence([MINE], 'accelerationist', idx, 3, 2, undefined, { opponentNodeIds: [THEIRS], maxContradicting: 1 });
    expect(r.contradicting.map(x => x.label)).toEqual(['F5']);
    expect(r.contradictingKeyPoints).toEqual([]);
  });
  it('with two slots and one disputing fact, the second slot is the opposing key point', () => {
    const idx: SourceEvidenceIndex = { ...KPI, [THEIRS]: { ...KPI[THEIRS], facts: [f(5, 'Red teams elicited weapons advice', 'disputes')] } };
    const r = retrieveSourceEvidence([MINE], 'accelerationist', idx, 3, 2, undefined, { opponentNodeIds: [THEIRS], maxContradicting: 2 });
    expect(r.contradicting).toHaveLength(1);
    expect(r.contradictingKeyPoints.map(k => k.doc_id)).toEqual(['kdoc-3']);
  });
  it('without opponent nodes, or with maxContradicting 0, no key point is added and there is no heading', () => {
    expect(retrieveSourceEvidence([MINE], 'accelerationist', KPI, 3, 2).formattedBlock).not.toContain('filed against the node');
    expect(retrieveSourceEvidence([MINE], 'accelerationist', KPI, 3, 2, undefined, { opponentNodeIds: [THEIRS], maxContradicting: 0 }).contradictingKeyPoints).toEqual([]);
  });
});
