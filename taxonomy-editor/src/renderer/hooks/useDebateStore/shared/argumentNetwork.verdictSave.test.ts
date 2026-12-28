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
const { sameDebateOnly } = await import('./sameDebate');
const { patchAnNode } = await import('./anNodePatch');
const { performFactCheckVerdict } = await import('./argumentNetwork');
const { recordUnsearched } = await import('./factCheckUnsearched');
const { factCheckUsageModel } = await import('./factCheckModel'); // t/3609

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
    if (wait === 'the search') expect(h.api.generateText.mock.calls.filter(([p]) => String(p).includes('WEB SEARCH RESULTS'))).toEqual([]); // not paid for
    expect(s.state.addTranscriptEntry).not.toHaveBeenCalled();
  });

  it('once left, stays stopped even when the first debate is opened again', () => {
    const first = { id: 'deb-1' };
    const state: Record<string, any> = { activeDebate: first, saveDebate: vi.fn() };
    const set = vi.fn((p: Record<string, unknown>) => { Object.assign(state, p); });
    const open = sameDebateOnly(() => state, set);
    state.activeDebate = { id: 'deb-2' };
    expect(open.get().activeDebate).toBeNull();
    state.activeDebate = first;
    expect(open.get().activeDebate).toBeNull();
    open.set({ activeDebate: { id: 'deb-1', changed: true } });
    expect(state.activeDebate).toBe(first);
  });

  // Tech Lead's case: a claim added while away would be numbered AN-1, and its verdict would land on the first debate's own AN-1.
  it('away during the extraction and back again leaves an older claim of the same number as it was', async () => {
    const s = makeStore();
    const first = s.state.activeDebate;
    const older = { ...other().argument_network.nodes[0]!, text: 'an older claim of the first debate' };
    first.argument_network = { nodes: [older], edges: [] };
    const answer = h.api.generateText.getMockImplementation()!;
    h.api.generateText.mockImplementation(async (prompt: string) => {
      if (!prompt.includes('WEB SEARCH RESULTS')) s.state.activeDebate = other();
      return answer(prompt);
    });
    h.api.generateTextWithSearch.mockImplementation(async () => { s.state.activeDebate = first; return { text: 'x', searchQueries: ['q'], citations: [] }; });
    h.api.computeQueryEmbedding.mockImplementation(async () => { s.state.activeDebate = first; return { vector: [0.1, 0.2] }; });
    await extractClaimsAndUpdateAN(STATEMENT, 'accelerationist', 'entry-1', ['acc-b-001'], s.get, s.set);
    s.state.activeDebate = first; // the reader is back
    expect(first.argument_network.nodes).toEqual([older]);
    expect(s.state.saveDebate).not.toHaveBeenCalled();
  });
});

describe('a claim number that now holds another claim (t/3523)', () => {
  it('leaves that claim as it was', () => {
    const state: Record<string, any> = { activeDebate: { id: 'deb-1', argument_network: { nodes: [{ id: 'AN-1', text: 'a newer claim' }], edges: [] } } };
    patchAnNode(() => state, (p) => Object.assign(state, p), { id: 'AN-1', text: 'the claim that was checked' }, { verification_status: 'disputed' });
    expect(state.activeDebate.argument_network.nodes).toEqual([{ id: 'AN-1', text: 'a newer claim' }]);
  });
});

describe('a check kept off a reused claim number adds nothing under it (t/3528)', () => {
  const setup = () => {
    const nodes = [{ id: 'AN-1', text: 'a newer claim' }];
    const state: Record<string, any> = { activeDebate: { id: 'deb-1', transcript: [], argument_network: { nodes, edges: [] } }, addTranscriptEntry: vi.fn() };
    return { state, nodes, get: () => state, set: (p: Record<string, unknown>) => { Object.assign(state, p); } };
  };
  const checked = () => ({ id: 'AN-1', text: 'the claim that was checked' }) as any;

  it('for a verdict: no transcript entry and no evidence claim', () => {
    const s = setup();
    expect(performFactCheckVerdict(checked(), { verdict: 'disputed', explanation: 'no' }, 'x', ['q'], [], s.get, s.set, 'entry-1', 'deb-1')).toBe(false);
    expect(s.state.addTranscriptEntry).not.toHaveBeenCalled();
    expect(s.state.activeDebate.argument_network).toEqual({ nodes: s.nodes, edges: [] });
  });

  it('for a check with no search: no transcript entry', () => {
    const s = setup();
    expect(recordUnsearched(checked(), '', 'test-model', 'deb-1', s.get, s.set)).toBe(false);
    expect(s.state.addTranscriptEntry).not.toHaveBeenCalled();
  });
});

describe('the automatic check asks the search engine for the claim (t/3523)', () => {
  it('passes the claim text as the search query', async () => {
    await savedClaim();
    expect(h.api.generateTextWithSearch).toHaveBeenCalledWith(expect.stringContaining(CLAIM), factCheckUsageModel(), CLAIM);
  });
});
