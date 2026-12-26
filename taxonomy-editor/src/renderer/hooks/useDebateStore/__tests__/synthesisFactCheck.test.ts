// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1828 — the structural anti-escape-hatch gate (t/1701 AC#3) must be LIVE at the
// production parse site, not just in the lib unit test. These drive the real
// `factCheckSelection` slice action (harness mocks the AI calls) and assert the
// gate + normalization + discrepancy emission on the fact-check transcript entry.

import { describe, it, expect } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { performFactCheckVerdict, runInlineFactCheck } from '../shared/argumentNetwork';
import { vi } from 'vitest';
import { factCheckPrompt } from '../../../prompts/debate';

const recorderMock = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/flight-recorder/index')>();
  return { ...actual, getGlobalRecorder: () => ({ record: recorderMock.record }) };
});

function setupDebate(content = 'The measure passed in 12 states across the country last year.') {
  const entry = {
    id: 'entry-1', timestamp: '2026-05-01T00:00:00.000Z', type: 'statement',
    speaker: 'accelerationist', content, taxonomy_refs: [] as string[], metadata: {},
  };
  useDebateStore.setState({
    activeDebate: makeSession({ phase: 'debate', transcript: [entry] }) as never,
    activeDebateId: 'session-1',
  });
  return content;
}

type FcMeta = {
  verdict: string; finding?: string; finding_points?: string[]; limit?: string; explanation?: string;
};

const FINDING = {
  finding: 'Accurate. Ten states passed the measure last year, as the claim says.',
  finding_points: ['The state legislative record lists ten enactments.'],
  limit: 'Only the legislative record was checked.',
};

function factCheckMeta() {
  const fc = useDebateStore.getState().activeDebate?.transcript.find(e => e.type === 'fact-check');
  return fc?.metadata?.fact_check as (FcMeta & { discrepancy?: Record<string, unknown> }) | undefined;
}

describe('factCheckSelection — live FactVerdict gate (t/1828)', () => {
  it('downgrades an unsourced partially_accurate to unverifiable in the slice (AC#1)', async () => {
    const claim = setupDebate();
    mockApi.generateText.mockResolvedValue({
      text: JSON.stringify({ verdict: 'partially_accurate', explanation: 'roughly right', sources: [] }),
    });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    const meta = factCheckMeta();
    expect(meta?.verdict).toBe('unverifiable');
    expect(meta?.discrepancy).toBeUndefined();
  });

  it('keeps partially_accurate and persists the discrepancy when it is sourced (AC#2)', async () => {
    const claim = setupDebate();
    mockApi.generateText.mockResolvedValue({
      text: JSON.stringify({
        verdict: 'partially_accurate', explanation: 'core right, count off', sources: [],
        discrepancy: { dimension: 'magnitude', claimed: '12 states', actual: '10 states', source: 'sit-001', severity: 'minor' },
      }),
    });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    const meta = factCheckMeta();
    expect(meta?.verdict).toBe('partially_accurate');
    expect(meta?.discrepancy).toMatchObject({ dimension: 'magnitude', claimed: '12 states', actual: '10 states', severity: 'minor' });
  });

  it('normalizes a legacy verified verdict to supported at the parse site', async () => {
    const claim = setupDebate();
    mockApi.generateText.mockResolvedValue({
      text: JSON.stringify({ verdict: 'verified', explanation: 'confirmed', sources: [] }),
    });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    expect(factCheckMeta()?.verdict).toBe('supported');
  });
});

describe('fact-check card fields (t/766)', () => {
  it('manual path stores finding, finding_points and limit; content has no title line or web note', async () => {
    const claim = setupDebate();
    mockApi.generateText.mockResolvedValue({
      text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed', sources: [], ...FINDING }),
    });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    const meta = factCheckMeta();
    expect(meta).toMatchObject(FINDING);
    const entry = useDebateStore.getState().activeDebate?.transcript.find(e => e.type === 'fact-check');
    expect(entry?.content).not.toContain('Fact Check:');
    expect(entry?.content).not.toContain('Web sources');
    expect(entry?.content.endsWith('confirmed')).toBe(true);
  });

  it('manual path: an old-shape response stores no card fields and still has verdict + explanation', async () => {
    const claim = setupDebate();
    mockApi.generateText.mockResolvedValue({
      text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed', sources: [] }),
    });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    const meta = factCheckMeta();
    expect(meta?.verdict).toBe('supported');
    expect(meta?.explanation).toBe('confirmed');
    expect(meta).not.toHaveProperty('finding');
    expect(meta).not.toHaveProperty('finding_points');
    expect(meta).not.toHaveProperty('limit');
  });

  it('manual path: a failed web search is not reported to the model as a search that ran', async () => {
    const claim = setupDebate();
    vi.mocked(factCheckPrompt).mockClear();
    mockApi.generateTextWithSearch.mockRejectedValueOnce(new Error('search down'));
    mockApi.generateText.mockResolvedValue({
      text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed', sources: [] }),
    });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    const args = vi.mocked(factCheckPrompt).mock.calls.at(-1) as unknown[];
    expect(args[4]).not.toContain('=== WEB SEARCH RESULTS ===');
    expect(args[4]).not.toContain('Web search unavailable');
    expect(args[6]).toBe(false);
  });

  it('manual path: the search engine is asked for the selected claim (t/3523)', async () => {
    const claim = setupDebate();
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed', sources: [] }) });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    expect(mockApi.generateTextWithSearch.mock.calls.at(-1)?.[2]).toBe(claim);
  });

  it('manual path: a successful web search is passed through as ran, with its results block', async () => {
    const claim = setupDebate();
    vi.mocked(factCheckPrompt).mockClear();
    mockApi.generateTextWithSearch.mockResolvedValueOnce({ text: 'Ten states enacted it.', searchQueries: ['q'], citations: [] });
    mockApi.generateText.mockResolvedValue({
      text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed', sources: [] }),
    });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    const args = vi.mocked(factCheckPrompt).mock.calls.at(-1) as unknown[];
    expect(args[4]).toContain('=== WEB SEARCH RESULTS ===\nTen states enacted it.');
    expect(args[6]).toBe(true);
  });

  function runInline(extra: Record<string, unknown>) {
    const addTranscriptEntry = vi.fn(() => 'e');
    const get = () => ({ addTranscriptEntry, activeDebate: null });
    const set = vi.fn();
    const pNode = { id: 'p1', text: 'Ten states passed the measure.' } as never;
    performFactCheckVerdict(
      pNode, { verdict: 'supported', explanation: 'confirmed', ...extra }, '', [], [], get, set, 'entry-1', 'session-1',
    );
    return (addTranscriptEntry.mock.calls[0] as unknown as [{ content: string; metadata: { fact_check: FcMeta } }])[0];
  }

  it('inline path stores finding, finding_points and limit; content has no title line or web note', () => {
    const entry = runInline(FINDING);
    expect(entry.metadata.fact_check).toMatchObject(FINDING);
    expect(entry.content).not.toContain('Fact Check:');
    expect(entry.content.endsWith('confirmed')).toBe(true);
  });

  it('inline path: an old-shape response stores no card fields', () => {
    const fc = runInline({}).metadata.fact_check;
    expect(fc.verdict).toBe('supported');
    expect(fc).not.toHaveProperty('finding');
    expect(fc).not.toHaveProperty('finding_points');
  });

  it('inline path: a finding whose opener contradicts the verdict is dropped', () => {
    const fc = runInline({ ...FINDING, finding: 'Disputed. Ten states passed the measure last year.' }).metadata.fact_check;
    expect(fc).not.toHaveProperty('finding');
  });

  // t/1170: the server's optional `grounding` rides with the fact-check it came from; absent stays absent.
  it.each(['google', 'tavily', 'none'] as const)('manual path keeps grounding %s on the fact-check entry', async (grounding) => {
    const claim = setupDebate();
    mockApi.generateTextWithSearch.mockResolvedValueOnce({ text: 'x', searchQueries: [], citations: [], grounding });
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed', sources: [] }) });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    expect(factCheckMeta()).toMatchObject({ web_search_grounding: grounding });
  });

  it('manual path: no grounding from the server stores no web_search_grounding (never defaulted to none)', async () => {
    const claim = setupDebate();
    mockApi.generateTextWithSearch.mockResolvedValueOnce({ text: 'x', searchQueries: [], citations: [] });
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed', sources: [] }) });
    await useDebateStore.getState().factCheckSelection(claim, 'entry-1');
    expect(factCheckMeta()).not.toHaveProperty('web_search_grounding');
  });

  it('inline path keeps grounding none, and omits the key when absent', () => {
    const run = (grounding?: 'none') => {
      const addTranscriptEntry = vi.fn(() => 'e');
      performFactCheckVerdict(
        { id: 'p1', text: 'Ten states passed the measure.' } as never, { verdict: 'supported', explanation: 'confirmed' },
        '', [], [], () => ({ addTranscriptEntry, activeDebate: null }), vi.fn(), 'entry-1', 'session-1', grounding,
      );
      return (addTranscriptEntry.mock.calls[0] as unknown as [{ metadata: { fact_check: Record<string, unknown> } }])[0].metadata.fact_check;
    };
    expect(run('none')).toMatchObject({ web_search_grounding: 'none' });
    expect(run()).not.toHaveProperty('web_search_grounding');
  });

  // Quality's gap on #5901: drive runInlineFactCheck itself so its own search-result read is pinned.
  it.each([['none', true], [undefined, false]] as const)('runInlineFactCheck stores the search grounding (%s)', async (grounding, expected) => {
    setupDebate();
    mockApi.generateTextWithSearch.mockResolvedValueOnce({ text: 'x', searchQueries: ['q'], citations: [], ...(grounding ? { grounding } : {}) });
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed', sources: [] }) });
    const node = { id: 'p1', text: 'Ten states passed the measure.', bdi_category: 'belief', specificity: 'precise' } as never;
    await runInlineFactCheck([node], () => useDebateStore.getState() as never, (partial: never) => useDebateStore.setState(partial), 'entry-1', useDebateStore.getState().activeDebate as never);
    const fc = factCheckMeta();
    if (expected) expect(fc).toMatchObject({ web_search_grounding: 'none' });
    else expect(fc).not.toHaveProperty('web_search_grounding');
  });
  it('only checks precise belief nodes and caps the batch at two', async () => {
    setupDebate();
    mockApi.generateTextWithSearch.mockResolvedValue({ text: 'evidence', searchQueries: ['q'], citations: [] });
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed' }) });
    const nodes = [
      { id: 'p4', text: 'precise policy', bdi_category: 'desire', specificity: 'precise' },
      { id: 'p5', text: 'vague belief', bdi_category: 'belief', specificity: 'vague' },
      { id: 'p1', text: 'first claim', bdi_category: 'belief', specificity: 'precise' },
      { id: 'p2', text: 'second claim', bdi_category: 'belief', specificity: 'precise' },
      { id: 'p3', text: 'third claim', bdi_category: 'belief', specificity: 'precise' },
    ];
    await runInlineFactCheck(nodes as never, () => useDebateStore.getState() as never, (partial: never) => useDebateStore.setState(partial), 'entry-1', useDebateStore.getState().activeDebate as never);
    expect(mockApi.generateTextWithSearch).toHaveBeenCalledTimes(2);
    expect(mockApi.generateText).toHaveBeenCalledTimes(2);
    expect(mockApi.generateTextWithSearch.mock.calls[0]?.[0]).toContain('Claim: "first claim"');
    expect(mockApi.generateTextWithSearch.mock.calls[1]?.[0]).toContain('Claim: "second claim"');
  });

  it('uses the successful search evidence in the prompt and records the retry label', async () => {
    setupDebate();
    vi.mocked(factCheckPrompt).mockClear();
    const rateLimit = Object.assign(new Error('limited'), { httpStatus: 429, retryAfterS: 0 });
    mockApi.generateTextWithSearch.mockRejectedValueOnce(rateLimit).mockResolvedValueOnce({
      text: 'Recent official evidence.', searchQueries: ['policy evidence'], citations: [], grounding: 'google',
    });
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed' }) });
    const node = { id: 'p1', text: 'Ten states passed the measure.', bdi_category: 'belief', specificity: 'precise' } as never;
    await runInlineFactCheck([node], () => useDebateStore.getState() as never, (partial: never) => useDebateStore.setState(partial), 'entry-1', useDebateStore.getState().activeDebate as never);
    expect(mockApi.generateTextWithSearch).toHaveBeenCalledTimes(2);
    expect(mockApi.generateTextWithSearch.mock.calls[0]?.[0]).toContain('Find recent, authoritative sources that support or contradict it.');
    const args = vi.mocked(factCheckPrompt).mock.calls.at(-1) as unknown[];
    expect(args[4]).toContain('=== WEB SEARCH RESULTS ===\nRecent official evidence.');
    expect(args[6]).toBe(true);
    expect(factCheckMeta()).toMatchObject({ web_search_used: true, web_search_evidence: 'Recent official evidence.', web_search_grounding: 'google' });
    expect(recorderMock.record).toHaveBeenCalledWith(expect.objectContaining({
      type: 'ai.retry',
      message: expect.stringContaining('during "fact check (web search)"'),
    }));
  });

  it('a reply with no search arrays counts as no search (t/3418)', async () => {
    setupDebate();
    mockApi.generateTextWithSearch.mockResolvedValueOnce({ text: 'Evidence without optional arrays.' });
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed' }) });
    const node = { id: 'p1', text: 'Ten states passed the measure.', bdi_category: 'belief', specificity: 'precise', verification_status: '' } as { id: string; text: string; bdi_category: string; specificity: string; verification_status: string };
    await runInlineFactCheck([node as never], () => useDebateStore.getState() as never, (partial: never) => useDebateStore.setState(partial), 'entry-1', useDebateStore.getState().activeDebate as never);
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(factCheckMeta()).toMatchObject({ verdict: 'unverifiable', web_search_used: false });
    expect(useDebateStore.getState().debateWarnings).toEqual([]);
  });

  it('a failed web search asks for no verdict and records the warning (t/3418)', async () => {
    setupDebate();
    vi.mocked(factCheckPrompt).mockClear();
    const failure = new Error('search down');
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockApi.generateTextWithSearch.mockRejectedValueOnce(failure);
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed' }) });
    const node = { id: 'p1', text: 'Ten states passed the measure.', bdi_category: 'belief', specificity: 'precise' } as never;
    await runInlineFactCheck([node], () => useDebateStore.getState() as never, (partial: never) => useDebateStore.setState(partial), 'entry-1', useDebateStore.getState().activeDebate as never);
    expect(factCheckPrompt).not.toHaveBeenCalled();
    expect(factCheckMeta()).toMatchObject({ verdict: 'unverifiable', web_search_used: false, model_answer: '' });
    expect(useDebateStore.getState().debateWarnings).toContain('Web verification unavailable for some claims');
    expect(warning).toHaveBeenCalledWith('[Verify] Web search failed for p1, proceeding without:', failure);
    expect(recorderMock.record).toHaveBeenCalledWith(expect.objectContaining({
      type: 'system.error', component: 'debate-store', level: 'warn',
      message: 'Inline verify web search failed for p1',
      error: expect.objectContaining({ name: 'Error', message: 'Error: search down' }),
    }));
    warning.mockRestore();
  });

  it('marks a claim pending and warns when verdict generation fails', async () => {
    setupDebate();
    const failure = new Error('verdict down');
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockApi.generateTextWithSearch.mockResolvedValueOnce({ text: 'Evidence.', searchQueries: ['q'], citations: [] });
    mockApi.generateText.mockRejectedValueOnce(failure);
    const node = { id: 'p1', text: 'Ten states passed the measure.', bdi_category: 'belief', specificity: 'precise', verification_status: '' } as { id: string; text: string; bdi_category: string; specificity: string; verification_status: string };
    await runInlineFactCheck([node as never], () => useDebateStore.getState() as never, (partial: never) => useDebateStore.setState(partial), 'entry-1', useDebateStore.getState().activeDebate as never);
    expect(node.verification_status).toBe('pending');
    expect(useDebateStore.getState().debateWarnings).toContain('Claim verification skipped');
    expect(warning).toHaveBeenCalledWith('[Verify] Inline verification failed for p1 (non-blocking):', failure);
    expect(recorderMock.record).toHaveBeenCalledWith(expect.objectContaining({
      type: 'system.error', component: 'debate-store', level: 'warn', message: 'Inline verification failed for p1',
      error: expect.objectContaining({ name: 'Error', message: 'Error: verdict down' }),
    }));
    warning.mockRestore();
  });

});
