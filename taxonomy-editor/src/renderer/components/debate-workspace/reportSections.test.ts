// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §1, §5): the Report's sections in page order, each omitted when empty; the outline lists exactly these.
import { describe, it, expect } from 'vitest';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { reportSections } from './reportSections';
import type { WhyState } from './whyGrounding';

const NO_WHY: WhyState = { status: 'hidden' };
const synth = (over: Record<string, unknown> = {}) => buildSynthesisView({
  synthesis: {
    topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
    argument_map: [{ claim_id: 'C1', claimant: 'skeptic' }],
    areas_of_agreement: [{ point: 'a', povers: ['skeptic'] }, { point: 'b', povers: ['skeptic'] }],
    areas_of_disagreement: [{ point: 'D?', type: 'EMPIRICAL', positions: [] }, { point: 'E?', type: 'VALUES', positions: [] }],
    preferences: [], cruxes: [{ question: 'c1', type: 'EMPIRICAL' }], unresolved_questions: ['q1', 'q2', 'q3'],
    ...over,
  },
  debaters: ['accelerationist', 'safetyist', 'skeptic'],
});
const keys = (v: ReturnType<typeof synth>, why: WhyState = NO_WHY) => reportSections(v, why).map(s => s.key);

describe('reportSections', () => {
  it('lists Conclusions, Disputes, then the former tabs, in page order, with the counts the page shows', () => {
    const ready: WhyState = { status: 'ready', camps: [{ camp: { id: 'safetyist', label: 'Safetyist' }, nodes: [{} as never] }], total: 53, taxonomyLoaded: true };
    const s = reportSections(synth(), ready);
    expect(s.map(x => x.key)).toEqual(['conclusions', 'disputes', 'common-ground', 'why', 'cruxes', 'open-questions', 'next-moves']);
    expect(Object.fromEntries(s.map(x => [x.key, x.count]))).toMatchObject({ conclusions: null, disputes: 2, 'common-ground': 2, why: 53, cruxes: 1, 'open-questions': 3 });
  });
  it('omits a section with nothing in it: no cruxes, no questions, no disputes', () => {
    expect(keys(synth({ cruxes: [], unresolved_questions: [], areas_of_disagreement: [] }))).toEqual(['conclusions', 'common-ground']);
  });
  it('Why is listed while the taxonomy loads (no count yet) and omitted with no grounding data', () => {
    const loading = reportSections(synth(), { status: 'loading' }).find(s => s.key === 'why');
    expect(loading).toMatchObject({ key: 'why', count: null });
    expect(keys(synth(), { status: 'ready', camps: [], total: 0, taxonomyLoaded: true })).not.toContain('why');
    expect(keys(synth(), NO_WHY)).not.toContain('why');
  });
});
