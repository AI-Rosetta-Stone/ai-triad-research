// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1699 (Quality, p/57#645): the find counter and the panel's own offsets both include the Why tab's text. Unlike useDebateFind.test.tsx this does not
// mock SynthesisTop, so a counter that forgets the Why state (panelFindOffsets without it) fails here.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook as rtlRenderHook, render as rtlRender, act, waitFor } from '@testing-library/react';
import type { TranscriptEntry } from '@lib/debate/types';
import { buildSynthesisView } from '@lib/debate/synthesisView';

const loadTaxonomyFile = vi.fn();
vi.mock('@bridge', () => ({ isElectronMode: () => false, api: { loadTaxonomyFile: (n: string) => loadTaxonomyFile(n), getNodeSources: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (sel: (s: unknown) => unknown) => sel({ getLabelForId: () => '' }) }));

import { useDebateFind } from './useDebateFind';
import { SynthesisTop, type SynthesisTopData } from './SynthesisTop';
import { resetWhyLookup } from './whyGrounding';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;
const renderHook = ((cb: Parameters<typeof rtlRenderHook>[0], options?: Parameters<typeof rtlRenderHook>[1]) => rtlRenderHook(cb, { ...options, wrapper: topicWrapper() })) as typeof rtlRenderHook;

const stmt = (id: string, relevance: string): TranscriptEntry =>
  ({ id, timestamp: 't', type: 'statement', speaker: 'safetyist', content: 'plain statement text', taxonomy_refs: [{ node_id: 'saf-desires-026', relevance }] }) as unknown as TranscriptEntry;
const synthEntry = { id: 'syn', timestamp: 't', type: 'synthesis', speaker: 'system', content: 'pointer' } as unknown as TranscriptEntry;
const transcript = [synthEntry, stmt('e1', 'zebra-only reasoning')];
const view = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
  synthesis: { topic_resolution: { restated_question: 'Q?', where_it_landed: 'L.', what_would_resolve_it: 'D.' }, areas_of_agreement: [], areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: [] },
  debaters: ['accelerationist', 'safetyist', 'skeptic'],
});
const top: SynthesisTopData = { entry: synthEntry, view };
// A panel text above the Why tab that also matches, so the Why match is number 1 and only the right offsets mark it.
const viewAbove = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
  synthesis: { topic_resolution: { restated_question: 'Q?', where_it_landed: 'L.', what_would_resolve_it: 'D.' }, areas_of_agreement: [{ point: 'zebra-only agreement', povers: ['skeptic'] }], areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: [] },
  debaters: ['accelerationist', 'safetyist', 'skeptic'],
});

beforeEach(() => {
  vi.clearAllMocks(); resetWhyLookup(); localStorage.clear();
  loadTaxonomyFile.mockImplementation((n: string) => Promise.resolve(n === 'safetyist' ? { nodes: [{ id: 'saf-desires-026', label: 'Uniform disclosure' }] } : { nodes: [] }));
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('find counts the Why tab', () => {
  it('useDebateFind counts a query that matches only a Why reference text', async () => {
    const hook = renderHook(() => useDebateFind({ id: 'd1', transcript } as never, top, { defaultTier: 'detailed' as never, setEntryDisplayTier: vi.fn() as never, pane: 'report' }));
    act(() => { hook.result.current.openFind(); hook.result.current.setFindInput('zebra-only'); });
    await waitFor(() => expect(hook.result.current.findTotal).toBe(1)); // the statement text has none; the debate's only match is the Why reference
  });
  it('the panel (SynthesisTop) numbers and marks that Why match from the same offsets', async () => {
    const { container } = render(<SynthesisTop top={top} debateId="d1" transcript={transcript} findQuery="zebra-only" findCurrentIndex={0} />);
    await waitFor(() => expect(container.querySelector('[data-find-index="0"]')?.textContent).toBe('zebra-only'));
    expect(container.querySelector('[data-find-index="0"]')?.classList.contains('debate-find-match-current')).toBe(true);
  });
  it('numbers the Why match after the panel text above it: with the match at index 1 the Why reference carries it, not index 0', async () => {
    const { container } = render(<SynthesisTop top={{ entry: synthEntry, view: viewAbove }} debateId="d1" transcript={transcript} findQuery="zebra-only" findCurrentIndex={1} />);
    await waitFor(() => expect(container.querySelector('.why-ref [data-find-index="1"]')).toBeTruthy());
    expect(container.querySelector('.why-ref [data-find-index="1"]')?.classList.contains('debate-find-match-current')).toBe(true);
  });
});
