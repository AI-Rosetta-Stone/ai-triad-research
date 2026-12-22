// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2642 (Quality on #7942): the two camp tab strips call useKeepTabInView with their own tab base id and the selected camp; removing either call site left every other test green.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react';
import type { TranscriptEntry } from '@lib/debate/types';
import { buildSynthesisView } from '@lib/debate/synthesisView';

const keep = vi.hoisted(() => vi.fn());
vi.mock('./useKeepTabInView', () => ({ useKeepTabInView: keep }));
const loadTaxonomyFile = vi.fn();
vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: (n: string) => loadTaxonomyFile(n), getNodeSources: vi.fn() } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (sel: (s: unknown) => unknown) => sel({ getLabelForId: () => '' }) }));

import { SynthesisPanelView } from './SynthesisPanel';
import { expandAllSections } from './expandAllSections.test-util';
import { resetWhyLookup } from './whyGrounding';

import { topicWrapper } from '../../topic/testing';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the synthesis view takes the topic's camps (condition 1)
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const render = ((ui: Parameters<typeof rtlRender>[0], options?: Parameters<typeof rtlRender>[1]) => rtlRender(ui, { ...options, wrapper: topicWrapper() })) as typeof rtlRender;

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const entry = (id: string, speaker: string, refs: [string, string][]): TranscriptEntry =>
  ({ id, timestamp: 't', type: 'statement', speaker, content: 'x', taxonomy_refs: refs.map(([node_id, relevance]) => ({ node_id, relevance })) }) as unknown as TranscriptEntry;
const transcript = [entry('e0', 'accelerationist', [['acc-beliefs-001', 'r']]), entry('e1', 'safetyist', [['saf-desires-026', 'r']])];
const TAXONOMY: Record<string, unknown> = {
  accelerationist: { nodes: [{ id: 'acc-beliefs-001', label: 'Acc belief' }] }, safetyist: { nodes: [{ id: 'saf-desires-026', label: 'Saf desire' }] }, skeptic: { nodes: [] }, situations: { nodes: [] },
};
const view = (argumentNetwork?: unknown) => buildSynthesisView({ camps: BUILTIN_AI_CONTEXT,
  synthesis: { topic_resolution: { restated_question: 'Q?', where_it_landed: 'L.' }, areas_of_agreement: [], areas_of_disagreement: [], preferences: [], cruxes: [], unresolved_questions: [] },
  debaters: CAMPS, argumentNetwork: argumentNetwork as never,
});
const nodes = [
  { id: 'A1', text: 'Accelerationist claim', speaker: 'accelerationist', source_entry_id: 'e0', computed_strength: 0.9 },
  { id: 'S1', text: 'Safetyist claim', speaker: 'safetyist', source_entry_id: 'e1', computed_strength: 0.8 },
];
const edges = [{ source: 'S1', target: 'A1', type: 'attacks' }];

beforeEach(() => {
  keep.mockClear(); resetWhyLookup(); localStorage.clear();
  loadTaxonomyFile.mockImplementation((n: string) => Promise.resolve(TAXONOMY[n]));
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('the camp tab strips keep the selected tab in view', () => {
  it('Strongest arguments calls the hook with the strip\'s tab base id (the tabs carry it) and the selected camp, and again when another camp is picked', () => {
    render(<SynthesisPanelView debateId="d1" view={view({ nodes, edges })} />);
    expandAllSections();
    const tab = screen.getByRole('tab', { name: /^Accelerationist/ });
    const [base, selected] = keep.mock.calls[keep.mock.calls.length - 1];
    expect(tab.id).toBe(`${base}-tab-accelerationist`);
    expect(selected.camp.id).toBe('accelerationist');
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    expect(keep.mock.calls[keep.mock.calls.length - 1][1].camp.id).toBe('safetyist');
  });
  it('the Why tab calls the hook with its tab base id and the selected camp, and again when another camp is picked', async () => {
    render(<SynthesisPanelView debateId="d1" view={view()} transcript={transcript} />);
    expandAllSections();
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Accelerationist/ })).toBeTruthy());
    const [base, selected] = keep.mock.calls[keep.mock.calls.length - 1];
    expect(screen.getByRole('tab', { name: /^Accelerationist/ }).id).toBe(`${base}-tab-accelerationist`);
    expect(selected.camp.id).toBe('accelerationist');
    fireEvent.click(screen.getByRole('tab', { name: /^Safetyist/ }));
    expect(keep.mock.calls[keep.mock.calls.length - 1][1].camp.id).toBe('safetyist');
  });
});
