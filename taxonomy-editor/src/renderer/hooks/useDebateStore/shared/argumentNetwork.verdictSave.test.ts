// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3420: the fact-check and steelman results must reach the claim that is IN the debate. Whole path (extraction,
// commit, analytics, steelman, fact check, save), read back from the store. Only the I/O edges are mocked.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  api: {
    generateText: vi.fn(),
    generateTextWithSearch: vi.fn(),
    computeQueryEmbedding: vi.fn(),
    fetchClaimAttribution: vi.fn(),
    sendDiagnosticsState: vi.fn(),
    nliClassify: vi.fn(),
    onGenerateTextProgress: vi.fn(() => () => {}),
  },
}));

vi.mock('@bridge', () => ({ api: h.api, setActiveDebateId: vi.fn(), isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../useTaxonomyStore', () => ({
  useTaxonomyStore: { getState: () => ({ edgesFile: { edges: [] }, getLabelForId: (id: string) => `label:${id}` }) },
}));
vi.mock('./modelConfig', () => ({ getConfiguredModel: () => 'test-model' }));
vi.mock('../../../lib/flightRecorderInit', () => ({ triggerManualDump: vi.fn() }));

const { extractClaimsAndUpdateAN } = await import('./argumentNetwork');

const CLAIM = 'Open weights models accelerate beneficial innovation across industry';
const STATEMENT = `${CLAIM} and science quickly`;

function makeStore() {
  const state: Record<string, any> = {
    activeDebate: {
      id: 'deb-1', title: 't', phase: 'debate', audience: 'general_public',
      transcript: [{ id: 'entry-1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: STATEMENT, taxonomy_refs: [] }],
      argument_network: { nodes: [], edges: [] },
      commitments: { safetyist: { asserted: ['Open weights models raise misuse risk'], conceded: [], challenged: [] } },
      diagnostics: { entries: {} },
    },
    debateWarnings: [] as string[],
    saveDebate: vi.fn().mockResolvedValue(undefined),
    addTranscriptEntry: vi.fn(),
  };
  const set = vi.fn((p: Record<string, any>) => Object.assign(state, p));
  return { state, get: () => state, set };
}

/** The claim as the debate holds it after the whole path ran. */
async function savedClaim() {
  const s = makeStore();
  await extractClaimsAndUpdateAN(STATEMENT, 'accelerationist', 'entry-1', ['acc-b-001'], s.get, s.set);
  return s.state.activeDebate.argument_network.nodes.find((n: any) => n.text === CLAIM);
}

beforeEach(() => {
  vi.clearAllMocks();
  const extraction = { claims: [{ text: CLAIM, bdi_category: 'belief', specificity: 'precise', base_strength: 0.7, steelman_of: 'safetyist' }] };
  const verdict = { verdict: 'disputed', explanation: 'The figure is out of date.', confidence: 'high' };
  h.api.generateText.mockImplementation(async (prompt: string) => ({ text: JSON.stringify(prompt.includes('WEB SEARCH RESULTS') ? verdict : extraction) }));
  h.api.generateTextWithSearch.mockResolvedValue({ text: 'sources say otherwise', searchQueries: ['q'], citations: [{ uri: 'https://example.org', title: 'e' }] });
  h.api.computeQueryEmbedding.mockResolvedValue({ vector: [0.1, 0.2] });
  h.api.fetchClaimAttribution.mockResolvedValue({ attributions: {}, summary: { attributed: 0, unattributed: 1, missing_embedding: 0, novel_argument: 0, decisions: [] } });
  h.api.nliClassify.mockResolvedValue({ results: [{ nli_entailment: 0.9 }] });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('check results reach the saved claim (t/3420)', () => {
  it('saves the fact check verdict, evidence and strength on the claim', async () => {
    const claim = await savedClaim();
    expect(h.api.generateTextWithSearch).toHaveBeenCalled(); // the check did run
    expect(claim.verification_status).toBe('disputed');
    expect(claim.verification_evidence).toBe('The figure is out of date.');
    expect(claim.scoring_method).toBe('fact_check');
  });

  it('counts the evidence once: the check sets the strength and its edge carries no weight', async () => {
    const s = makeStore();
    await extractClaimsAndUpdateAN(STATEMENT, 'accelerationist', 'entry-1', ['acc-b-001'], s.get, s.set);
    // addTranscriptEntry is a stub, so the fact-check claim and its edge are still committed through the real path.
    const an = s.state.activeDebate.argument_network;
    const claim = an.nodes.find((n: any) => n.text === CLAIM);
    const edge = an.edges.find((e: any) => e.target === claim.id && e.attack_type === 'rebut');
    expect(edge?.weight).toBe(0);
    expect(claim.base_strength).toBeCloseTo(0.15);
    expect(claim.computed_strength).toBeCloseTo(0.15);
  });

  it('saves the steelman result on the claim', async () => {
    const claim = await savedClaim();
    expect(h.api.nliClassify).toHaveBeenCalled(); // the check did run
    expect(claim.steelman_check?.verdict).toBeDefined();
  });

  it('saves pending on the claim when the check fails', async () => {
    h.api.generateText.mockImplementation(async (prompt: string) => {
      if (prompt.includes('WEB SEARCH RESULTS')) throw new Error('verdict down');
      return { text: JSON.stringify({ claims: [{ text: CLAIM, bdi_category: 'belief', specificity: 'precise', base_strength: 0.7 }] }) };
    });
    const claim = await savedClaim();
    expect(claim.verification_status).toBe('pending');
  });
});

describe('the reader opens another debate while the step runs (t/3420)', () => {
  const other = () => ({
    id: 'deb-2', title: 'o', phase: 'debate', audience: 'general_public', transcript: [], commitments: {}, diagnostics: { entries: {} },
    argument_network: { nodes: [{ id: 'AN-1', text: 'unrelated claim', speaker: 'skeptic', base_strength: 0.8, computed_strength: 0.8, source_entry_id: 'x', taxonomy_refs: [], turn_number: 1 }], edges: [] },
  });

  it.each(['the extraction', 'the search', 'the verdict', 'the steelman check'])('switching during %s leaves the second debate as it was', async (wait) => {
    const s = makeStore();
    const second = other();
    const open = () => { s.state.activeDebate = second; };
    const answer = h.api.generateText.getMockImplementation()!;
    h.api.generateText.mockImplementation(async (prompt: string) => {
      if (wait === 'the verdict' ? prompt.includes('WEB SEARCH RESULTS') : wait === 'the extraction') open();
      return answer(prompt);
    });
    if (wait === 'the search') h.api.generateTextWithSearch.mockImplementation(async () => { open(); return { text: 'sources say otherwise', searchQueries: ['q'], citations: [] }; });
    if (wait === 'the steelman check') h.api.nliClassify.mockImplementation(async () => { open(); return { results: [{ nli_entailment: 0.9 }] }; });
    const savedOther: unknown[] = [];
    s.state.saveDebate.mockImplementation(async () => { if (s.state.activeDebate === second) savedOther.push(1); });

    await extractClaimsAndUpdateAN(STATEMENT, 'accelerationist', 'entry-1', ['acc-b-001'], s.get, s.set);

    expect(s.state.activeDebate).toEqual(other());
    expect(savedOther).toEqual([]);
    expect(s.state.addTranscriptEntry).not.toHaveBeenCalled();
  });
});
