// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3823: work started on a draft keeps the draft's rule after the author opens another debate.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { setDraftConfinement, isDraftConfined, holdDraftWork } from '../../../bridge/draftConfinement';
import registry from '../../../../../../ai-models.json';

const h = vi.hoisted(() => ({ model: '', generateText: vi.fn(), computeQueryEmbedding: vi.fn(), fetchClaimAttribution: vi.fn(), sendDiagnosticsState: vi.fn(), nliClassify: vi.fn(), onGenerateTextProgress: vi.fn(() => () => {}) }));
vi.mock('@bridge', async () => {
  const { confineDraftCalls: confine } = await import('../../../bridge/draftConfinement');
  return { api: confine(h as never), setActiveDebateId: vi.fn(), isElectronMode: () => true };
});
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({ edgesFile: { edges: [] }, getLabelForId: (id: string) => id }) } }));
vi.mock('../shared/modelConfig', () => ({ getConfiguredModel: () => h.model }));

const CLAUDE = registry.models.find(m => m.backend === 'claude')!.id;
h.model = CLAUDE;
const STATEMENT = 'Open weights models accelerate beneficial innovation across industry and science quickly';

afterEach(() => { setDraftConfinement(() => null); vi.restoreAllMocks(); });

describe('the claim step on a draft, with another debate opened while it runs', () => {
  it('embeds every claim on this computer', async () => {
    const { extractClaimsAndUpdateAN } = await import('../shared/argumentNetwork');
    const draft = {
      id: 'draft', use: 'test_draft', debate_model: CLAUDE, title: 't', phase: 'debate', audience: 'general',
      transcript: [{ id: 'e1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: STATEMENT, taxonomy_refs: [] }],
      argument_network: { nodes: [], edges: [] }, commitments: {}, diagnostics: { entries: {} },
    };
    const state: Record<string, unknown> = { activeDebate: draft, debateWarnings: [], saveDebate: vi.fn().mockResolvedValue(undefined), addTranscriptEntry: vi.fn() };
    setDraftConfinement(() => state.activeDebate as never);
    h.generateText.mockResolvedValue({ text: JSON.stringify({ claims: [
      { text: 'Open weights models accelerate beneficial innovation across industry', base_strength: 0.7 },
      { text: 'Science quickly advances strongly', base_strength: 0.6 },
    ] }) });
    h.computeQueryEmbedding.mockImplementation(async () => {
      state.activeDebate = { id: 'other', transcript: [] }; // the author opens another debate during the first embedding
      return { vector: [0.1, 0.2] };
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await extractClaimsAndUpdateAN(STATEMENT, 'accelerationist', 'e1', [], () => state as never, (p: object) => Object.assign(state, p));

    expect(h.computeQueryEmbedding.mock.calls.length).toBeGreaterThan(1);
    for (const call of h.computeQueryEmbedding.mock.calls) expect(call[1]).toEqual({ localOnly: true });
    expect(isDraftConfined()).toBe(false); // released when the step finished
  });
});

describe('holdDraftWork', () => {
  it('holds the rule until the work fails too, and does nothing for an ordinary debate', async () => {
    let open: object | null = { id: 'd', use: 'test_draft' };
    setDraftConfinement(() => open);
    let fail!: (e: Error) => void;
    const work = holdDraftWork(new Promise<void>((_resolve, reject) => { fail = reject; }));
    open = null;
    expect(isDraftConfined()).toBe(true);
    fail(new Error('boom'));
    await expect(work).rejects.toThrow('boom');
    expect(isDraftConfined()).toBe(false);

    const plain = Promise.resolve();
    expect(holdDraftWork(plain)).toBe(plain);
  });
});
