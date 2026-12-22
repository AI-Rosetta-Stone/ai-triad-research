// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1699 (docs/ux/debate-why-tab.md §4): in-debate find reaches the Why tab: node labels and reasoning text are counted, the tab and camp holding the
// current match are selected, and a row holding a match opens.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, waitFor } from '@testing-library/react';
import type { TranscriptEntry } from '@lib/debate/types';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { groundingFor } from '@lib/debate/grounding';

const loadTaxonomyFile = vi.fn();
vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: (n: string) => loadTaxonomyFile(n), getNodeSources: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (sel: (s: unknown) => unknown) => sel({ getLabelForId: () => '' }) }));

import { SynthesisPanelView } from './SynthesisPanel';
import { synthesisFindOffsets } from './synthesisFind';
import { whyFindTexts, whyCampAt, whyRowsWithMatch } from './whyFind';
import { resetWhyLookup, WHY_CAMPS, type WhyState, type GroundingLookup } from './whyGrounding';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the grounding category takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const entry = (id: string, speaker: string, refs: [string, string][]): TranscriptEntry =>
  ({ id, timestamp: 't', type: 'statement', speaker, content: 'x', taxonomy_refs: refs.map(([node_id, relevance]) => ({ node_id, relevance })) }) as unknown as TranscriptEntry;
const transcript: TranscriptEntry[] = [
  entry('e0', 'accelerationist', [['acc-beliefs-001', 'acc reason one']]),
  entry('e1', 'safetyist', [['saf-desires-026', 'saf reason'], ['saf-desires-030', 'other saf thing']]),
  entry('e2', 'skeptic', [['skp-intentions-107', 'skp intention']]),
];
const TAXONOMY: Record<string, unknown> = {
  accelerationist: { nodes: [{ id: 'acc-beliefs-001', label: 'Acc belief one' }] },
  safetyist: { nodes: [{ id: 'saf-desires-026', label: 'Uniform disclosure' }, { id: 'saf-desires-030', label: 'Second desire' }] },
  skeptic: { nodes: [{ id: 'skp-intentions-107', label: 'Coupling audits' }] },
  situations: { nodes: [] },
};
const LABELS: Record<string, string> = { 'acc-beliefs-001': 'Acc belief one', 'saf-desires-026': 'Uniform disclosure', 'saf-desires-030': 'Second desire', 'skp-intentions-107': 'Coupling audits' };
const lookup: GroundingLookup = { label: id => LABELS[id], tier: () => undefined };
const why = (taxonomyLoaded = true): WhyState => ({
  status: 'ready', taxonomyLoaded, total: 4,
  camps: WHY_CAMPS.map(camp => ({ camp, nodes: groundingFor(transcript, lookup, { camps: BUILTIN_AI_CONTEXT, speakers: [camp.id] }).nodes })).filter(c => c.nodes.length > 0),
});
const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
  synthesis: {
    topic_resolution: { restated_question: 'Q?', where_it_landed: 'Landed.', what_would_resolve_it: 'Data.' },
    areas_of_agreement: [{ point: 'agree', povers: ['skeptic'] }], areas_of_disagreement: [], preferences: [],
    cruxes: [{ question: 'A crux about disclosure?', type: 'EMPIRICAL' }], unresolved_questions: [],
  },
  debaters: ['accelerationist', 'safetyist', 'skeptic'],
});

beforeEach(() => {
  vi.clearAllMocks(); resetWhyLookup(); localStorage.clear();
  loadTaxonomyFile.mockImplementation((n: string) => Promise.resolve(TAXONOMY[n]));
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('Why tab find: the counter', () => {
  it('lists labels then reasoning in render order, and searches no label when the taxonomy did not load', () => {
    expect(whyFindTexts(why()).map(t => t.key)).toEqual([
      'why.accelerationist.acc-beliefs-001.l', 'why.accelerationist.acc-beliefs-001.r0',
      'why.safetyist.saf-desires-026.l', 'why.safetyist.saf-desires-026.r0', 'why.safetyist.saf-desires-030.l', 'why.safetyist.saf-desires-030.r0',
      'why.skeptic.skp-intentions-107.l', 'why.skeptic.skp-intentions-107.r0',
    ]);
    expect(whyFindTexts(why(false)).every(t => t.key.includes('.r'))).toBe(true);
    expect(whyFindTexts({ status: 'loading' })).toEqual([]);
  });
  it('numbers the Why matches after Strongest arguments and before Cruxes, and names the camp of the current one', () => {
    const w = why();
    const { total, offsets } = synthesisFindOffsets(view, 'disclosure', w); // the crux (after the Why tab) and the safetyist label (in it)
    expect(total).toBe(2);
    expect(offsets.get('why.safetyist.saf-desires-026.l')).toBe(0);
    expect(whyCampAt(w, 'disclosure', 0, offsets)).toBe('safetyist');
    expect(whyCampAt(w, 'disclosure', 1, offsets)).toBeNull();
    expect(synthesisFindOffsets(view, 'disclosure').total).toBe(1); // without the Why state only the crux counts
  });
  it('reports the camp\'s rows that hold a match', () => {
    expect([...whyRowsWithMatch(why(), 'saf', 'safetyist')].sort()).toEqual(['saf-desires-026', 'saf-desires-030']);
    expect([...whyRowsWithMatch(why(), 'other saf', 'safetyist')]).toEqual(['saf-desires-030']);
    expect([...whyRowsWithMatch(why(), 'other saf', 'skeptic')]).toEqual([]);
  });
});

describe('whyCampAt guards', () => {
  it('returns null for an empty query, a negative current, or a match with no offset', () => {
    const w = why();
    const offsets = new Map([['why.safetyist.saf-desires-026.r0', 0]]);
    expect(whyCampAt(w, '', 0, offsets)).toBeNull();
    expect(whyCampAt(w, 'saf', -1, offsets)).toBeNull();
    expect(whyCampAt(w, 'saf', 0, new Map())).toBeNull();
    expect(whyCampAt(w, 'saf', 0, offsets)).toBe('safetyist');
    expect(whyCampAt(w, 'saf', 5, offsets)).toBeNull();
  });
});

describe('Why tab find: the panel', () => {
  const mountFind = (query: string, current: number) => {
    const { offsets } = synthesisFindOffsets(view, query, why());
    return render(<SynthesisPanelView debateId="d1" view={view} transcript={transcript} find={{ query, current, offsets }} />);
  };
  it('opens the Why tab on the camp and row that hold the current match, marking it', async () => {
    mountFind('other saf', 0);
    await screen.findByRole('tablist', { name: 'Why by camp' });
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Safetyist/ }).getAttribute('aria-selected')).toBe('true'));
    const open = screen.getByRole('button', { name: /saf-desires-030/ });
    expect(open.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /saf-desires-026/ }).getAttribute('aria-expanded')).toBe('false');
    const mark = document.querySelector('[data-find-index="0"]');
    expect(mark?.textContent).toBe('other saf');
    expect(mark?.classList.contains('debate-find-match-current')).toBe(true);
  });
  it('numbers two matches in two references from their own offsets: the current one (1) is the second, not the first', async () => {
    mountFind('saf', 1); // 'saf reason' (saf-desires-026) is match 0, 'other saf thing' (saf-desires-030) is match 1
    await waitFor(() => expect(document.querySelector('[data-find-index="1"]')).toBeTruthy());
    const first = document.querySelector('[data-find-index="0"]');
    const second = document.querySelector('[data-find-index="1"]');
    expect(first?.closest('.why-ref')?.textContent).toContain('saf reason');
    expect(second?.closest('.why-ref')?.textContent).toContain('other saf thing');
    expect(second?.classList.contains('debate-find-match-current')).toBe(true);
    expect(first?.classList.contains('debate-find-match-current')).toBe(false);
  });
  it('highlights a label match and opens its row', async () => {
    mountFind('coupling', 0);
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Skeptic/ }).getAttribute('aria-selected')).toBe('true'));
    expect(screen.getByRole('button', { name: /skp-intentions-107/ }).getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-find-index="0"]')?.textContent).toBe('Coupling');
  });
});
