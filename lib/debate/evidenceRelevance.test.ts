// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2329 (t/2328 A): the evidence brief is ranked by the plan's argument, not only by the target nodes. Deterministic, no model call.
import { describe, it, expect } from 'vitest';
import { retrieveSourceEvidence, selectKeyPoints, DEFAULT_EVIDENCE_BUDGET, RELEVANCE_WORDS_CAP, type SourceEvidenceIndex } from './evidenceFromSummaries.js';
import { planArgumentText } from './turnPipeline/stage-evidence.js';
import type { PlanWorkProduct } from './types.js';

const NODE = 'acc-beliefs-001';
const f = (n: number, claim: string, extra: Record<string, unknown> = {}) => ({ claim, label: `F${n}`, doc_id: `doc-${n}`, specificity: 'precise', ...extra });
const kp = (n: number, point: string) => ({ stance: 'supports', pov: 'accelerationist', point, verbatim: `v${n}`, doc_id: `doc-${n}` });

const INDEX: SourceEvidenceIndex = {
  [NODE]: {
    facts: [
      f(1, 'Training compute doubled every six months between 2018 and 2023'),
      f(2, 'Chip export controls reduced datacentre build-outs in three regions'),
      f(3, 'Regulatory sandboxes shortened approval cycles in Singapore'),
      f(4, 'Open-weight releases cut inference prices by eighty percent'),
      f(5, 'Export licences for advanced chips took ninety days on average'),
    ],
    keyPoints: [kp(1, 'Openness speeds diffusion of safety tooling'), kp(2, 'Chip export controls shift where frontier training happens'), kp(3, 'Early deployment surfaces failure modes sooner')],
  },
};
const ids = (r: { facts: { label: string }[] }) => r.facts.map((x) => x.label);

describe('retrieveSourceEvidence ranks by the plan argument (t/2329)', () => {
  const query = 'Chip export controls and advanced export licences decide where datacentre capacity is built';

  it('without a query the order is the old one (specificity, then diversity)', () => {
    const r = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2);
    expect(ids(r)).toEqual(['F1', 'F2', 'F3']);
    expect(r.keyPoints.map((k) => k.doc_id)).toEqual(['doc-1', 'doc-2']);
  });
  it('with a query the facts about it come first, from the pool of the target nodes only', () => {
    const r = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2, undefined, { queryText: query });
    expect(ids(r).slice(0, 2).sort()).toEqual(['F2', 'F5']);
    expect(ids(r)).toHaveLength(3);
  });
  it('a key point about the query wins the tier over an earlier one', () => {
    const r = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 1, undefined, { queryText: query });
    expect(r.keyPoints.map((k) => k.doc_id)).toEqual(['doc-2']);
  });
  it('a query that matches nothing changes nothing', () => {
    const base = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2);
    const none = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2, undefined, { queryText: 'zebra giraffe okapi' });
    expect(ids(none)).toEqual(ids(base));
    expect(none.keyPoints).toEqual(base.keyPoints);
  });
  it('the relevance bonus is capped: five shared words and fifty earn the same', () => {
    const many = Array.from({ length: 50 }, (_, i) => `chip${i}`).join(' ');
    const idx: SourceEvidenceIndex = { [NODE]: { facts: [f(1, 'alpha bravo charlie delta echo'), f(2, 'zulu yankee xray whiskey victor')], keyPoints: [] } };
    const a = retrieveSourceEvidence([NODE], 'accelerationist', idx, 1, 0, undefined, { queryText: 'alpha bravo charlie delta echo' });
    const b = retrieveSourceEvidence([NODE], 'accelerationist', idx, 1, 0, undefined, { queryText: `alpha bravo charlie delta echo ${many}` });
    expect(RELEVANCE_WORDS_CAP).toBe(5);
    expect(ids(a)).toEqual(ids(b));
  });
  it('a relevant fact does not displace the first disputing fact (the relevance weight is a nudge, not an override)', () => {
    const idx: SourceEvidenceIndex = { [NODE]: { facts: [
      f(1, 'chip controls matter greatly here'), f(2, 'chip controls shift supply chains'), f(3, 'chip controls delay training runs'),
      f(4, 'an unrelated disputed measurement of sandboxes', { doc_position: 'disputes' }),
    ], keyPoints: [] } };
    const r = retrieveSourceEvidence([NODE], 'accelerationist', idx, 3, 0, undefined, { queryText: 'chip controls' });
    expect(ids(r)).toContain('F4');
  });
});

describe('the diagnostics carry the shared-word counts of every candidate (Comp-Linguist p/183#210)', () => {
  const query = 'Chip export controls and advanced export licences decide where datacentre capacity is built';
  it('selected and rejected counts are uncapped and cover every deduped candidate', () => {
    const r = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2, undefined, { queryText: query });
    const sw = r.diversity!.shared_words!;
    expect(sw.selected).toHaveLength(3);
    expect(sw.selected.length + sw.rejected.length).toBe(r.diversity!.candidate_count);
    expect(Math.max(...sw.selected)).toBeGreaterThanOrEqual(3); // F2: chip, export, controls, datacentre
  });
  it('absent without a query', () => {
    expect(retrieveSourceEvidence([NODE], 'accelerationist', INDEX, 3, 2).diversity!.shared_words).toBeUndefined();
  });
});

describe('the budget is a parameter', () => {
  it('the default is 3 facts and 2 key points', () => {
    expect(DEFAULT_EVIDENCE_BUDGET).toEqual({ facts: 3, keyPoints: 2 });
  });
  it.each([[2, 1], [3, 2], [5, 3]])('%i facts and %i key points', (facts, keyPoints) => {
    const r = retrieveSourceEvidence([NODE], 'accelerationist', INDEX, facts, keyPoints);
    expect(r.facts).toHaveLength(Math.min(facts, 5));
    expect(r.keyPoints).toHaveLength(Math.min(keyPoints, 3));
  });
});

describe('selectKeyPoints without a relevance function is unchanged', () => {
  it('keeps the old order', () => {
    const pts = [kp(1, 'a'), kp(2, 'b'), kp(3, 'c')];
    expect(selectKeyPoints(pts, 'accelerationist', 2).map((k) => k.doc_id)).toEqual(['doc-1', 'doc-2']);
  });
});

describe('planArgumentText', () => {
  it('joins the sketch, the claims and each move detail, and skips empty ones', () => {
    const plan = { strategic_goal: 'g', argument_sketch: 'sketch words', target_claims: ['claim one', ''], planned_moves: [{ move: 'ASSERT', detail: 'move detail' }], anticipated_responses: [] } as unknown as PlanWorkProduct;
    expect(planArgumentText(plan)).toBe('sketch words claim one move detail');
  });
  it('survives a plan with no claims or moves', () => {
    expect(planArgumentText({ argument_sketch: 'only this' } as unknown as PlanWorkProduct)).toBe('only this');
  });
});
