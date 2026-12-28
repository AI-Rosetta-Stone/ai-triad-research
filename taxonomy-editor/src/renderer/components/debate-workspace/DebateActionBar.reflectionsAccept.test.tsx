// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1374 (PI): accepting a reflection closed the Reflections window and re-ran requestReflections 2 ms after the
// enrichment. This mounts the real DebateActions (which owns the panel's open state) over the REAL debate store with
// the bridge mocked, opens Reflections from the Tools menu, accepts one of two proposals, and spies on
// requestReflections with new Error().stack so a stray caller names itself.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { mockApi, mockTaxonomyState, makeSession } from '../../hooks/useDebateStore/__tests__/storeTestHarness';
import { useDebateStore } from '../../hooks/useDebateStore';

const { mockRecord } = vi.hoisted(() => ({ mockRecord: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: mockRecord, setEventContext: vi.fn() }),
}));

// t/3600: these tests are about other things; the near-copy check is tested with reflectionReview/.
vi.mock('./reflectionReview/useNearCopies', async original => ({
  ...(await original<Record<string, unknown>>()),
  useNearCopies: (reflections: { pover: string; edits: unknown[]; new_item_proposals?: unknown[] }[]) => ({ failed: false, copies: Object.fromEntries(reflections.flatMap(r => [
    ...r.edits.map((_, i) => [`${r.pover}#edit${i}`, { near: null }]),
    ...(r.new_item_proposals ?? []).map((_, i) => [`${r.pover}#new${i}`, { near: null }]),
  ])) }),
}));
vi.mock('../../hooks/useTierInfo', () => ({ useTierInfo: () => ({ usage: null, tier: 'free' }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useAuthStatus: () => ({ user: 'u', anonymous: false, idp: 'github' }) }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => true }));

// The harness stubs phaseTransitions for the store; the action bar (first imported here) reads the real getCurrentPhase.
vi.doMock('@lib/debate/phaseTransitions', async (orig) => ({ ...(await orig<Record<string, unknown>>()) }));
// The harness mocks useTaxonomyStore without a hook form; the panel and the action bar call it as one.
vi.doMock('../../hooks/useTaxonomyStore', () => {
  const hook = (selector: (s: unknown) => unknown) => selector(hook.getState());
  hook.getState = () => ({ ...mockTaxonomyState, navigateToNode: vi.fn() });
  hook.setState = vi.fn();
  hook.subscribe = vi.fn();
  return { useTaxonomyStore: hook };
});
const { DebateActions } = await import('./DebateActionBar');

const povNode = (id: string) => ({ id, category: 'Beliefs', label: `L ${id}`, description: `D ${id}` });

function seedDebate() {
  mockTaxonomyState.accelerationist = { nodes: [povNode('acc-beliefs-003'), povNode('acc-beliefs-010')] } as never;
  useDebateStore.setState({
    activeDebate: makeSession({
      phase: 'debate',
      active_povers: ['accelerationist'],
      transcript: [{
        id: 'e1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'X',
        taxonomy_refs: [{ node_id: 'acc-beliefs-010' }],
        metadata: { injection_manifest: { povNodeIds: ['acc-beliefs-010'] } },
      }],
      argument_network: {
        nodes: [{ id: 'AN-1', text: 'claim', speaker: 'accelerationist', source_entry_id: 'e1', taxonomy_refs: ['acc-beliefs-010'], turn_number: 1, computed_strength: 0.6 }],
        edges: [],
      },
    }) as never,
  });
  mockApi.generateText.mockResolvedValue({
    text: JSON.stringify({
      reflection_summary: 's',
      edits: [
        { disposition: 'edit_existing', edit_type: 'revise', node_id: 'acc-beliefs-010', category: 'Beliefs', current_label: 'Old', proposed_label: 'New A', current_description: 'd', proposed_description: 'nd A', rationale: 'r', confidence: 'high', evidence_entries: ['AN-1'] },
        { disposition: 'edit_existing', edit_type: 'qualify', node_id: 'acc-beliefs-003', category: 'Beliefs', current_label: 'Old', proposed_label: 'New B', current_description: 'd', proposed_description: 'nd B', rationale: 'r', confidence: 'high', evidence_entries: ['AN-1'] },
      ],
    }),
  });
}

const props = { showParamHistory: false, setShowParamHistory: vi.fn(), showEvaluation: false, setShowEvaluation: vi.fn(), onExport: vi.fn() } as never;

describe('Accepting a reflection with the panel open (t/1374, real DebateActions + real debate store)', () => {
  beforeEach(() => { mockRecord.mockClear(); vi.clearAllMocks(); });

  it('the panel stays mounted after an Accept, requestReflections is not called again, and the other proposal is untouched', async () => {
    seedDebate();
    const real = useDebateStore.getState().requestReflections;
    const stacks: string[] = [];
    const spy = vi.fn((...a: Parameters<typeof real>) => { stacks.push(new Error('requestReflections caller').stack ?? ''); return real(...a); });
    useDebateStore.setState({ requestReflections: spy } as never);

    renderWithTopic(<DebateActions {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /^Tools/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Reflections/ }));
    await waitFor(() => expect(useDebateStore.getState().reflections[0]?.edits).toHaveLength(2));
    expect(spy).toHaveBeenCalledTimes(1); // the menu click, the one legitimate call
    expect(document.querySelector('.reflections-panel')).not.toBeNull();

    // t/3600: these two rewrites aren't in the three-line form, so each is taken as edited text.
    for (const use of await screen.findAllByRole('button', { name: 'Use proposed text' })) fireEvent.click(use);
    const acceptButtons = await screen.findAllByRole('button', { name: 'Apply edited text' });
    await act(async () => { fireEvent.click(acceptButtons[0]); });
    await waitFor(() => expect(useDebateStore.getState().reflections[0].edits[0].status).toBe('approved'));
    await act(async () => { await new Promise(r => setTimeout(r, 50)); }); // let any follow-on effect fire

    expect(document.querySelector('.reflections-panel')).not.toBeNull(); // (a) the panel stays open
    expect(spy, `requestReflections ran again; callers:\n${stacks.slice(1).join('\n---\n')}`).toHaveBeenCalledTimes(1); // (b)
    expect(useDebateStore.getState().reflections[0].edits[1].status).toBe('pending'); // (c)
  });
});
