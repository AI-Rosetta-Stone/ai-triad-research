// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/723 (TaxonomyServer p/74#78): the server blocks /api/nli/* for anonymous callers, so the Steelman NLI check
// is not requested for an anonymous session (it fired about 15 times per Quick Take, each a 403).
// Harness FIRST so its hoisted mocks register before the store.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { runSteelmanValidation } from '../shared/argumentNetwork';
import { resetAnonRouteGateForTests } from '../../../utils/anonRouteGate';

const recorderMock = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/flight-recorder/index')>();
  return { ...actual, getGlobalRecorder: () => ({ record: recorderMock.record }) };
});

function node(steelman_of = 'safetyist') {
  return { id: 'n1', text: 'steelman text', steelman_of };
}
const debate = makeSession({ phase: 'debate' }) as never;
const get = () => ({ activeDebate: { commitments: { safetyist: { asserted: ['a claim', 'another claim'] } } } });

function makeStore(asserted = ['a claim', 'another claim'], addTranscriptEntry?: (entry: { type: string; speaker: string; content: string; taxonomy_refs: string[] }) => string) {
  const state = {
    activeDebate: { commitments: { safetyist: { asserted } } },
    debateWarnings: [] as string[],
    ...(addTranscriptEntry ? { addTranscriptEntry } : {}),
  };
  return { get: () => state, set: vi.fn(), state };
}

describe('Steelman NLI check and anonymous sessions (t/723)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAnonRouteGateForTests();
  });

  it('anonymous: no /api/nli request, and the node gets an honest unchecked verdict', async () => {
    mockApi.checkAnonymousSession.mockResolvedValue(true);
    const n = node() as { steelman_check?: { verdict: string; reason: string } };
    const store = makeStore();
    await runSteelmanValidation([n as never], store.get, store.set, 'accelerationist' as never, debate);
    expect(mockApi.nliClassify).not.toHaveBeenCalled();
    expect(n.steelman_check).toEqual({ verdict: 'unchecked', reason: 'The steelman check needs a signed-in session' });
    expect(store.set).toHaveBeenCalledWith({ activeDebate: store.state.activeDebate });
    expect(recorderMock.record).toHaveBeenCalledWith({
      type: 'state.change',
      component: 'argument-network',
      level: 'info',
      message: 'Skipped /api/nli/classify for an anonymous visitor (t/678)',
    });
  });

  it('signed in: the NLI check is requested as before', async () => {
    mockApi.checkAnonymousSession.mockResolvedValue(false);
    mockApi.nliClassify.mockResolvedValue({ results: [{ nli_entailment: 0.9 }, { nli_entailment: 0.8 }] });
    const n = node() as { steelman_check?: { verdict: string } };
    await runSteelmanValidation([n as never], get, vi.fn(), 'accelerationist' as never, debate);
    expect(mockApi.nliClassify).toHaveBeenCalledTimes(1);
    expect(n.steelman_check?.verdict).not.toBe('unchecked');
  });

  it('does not check anonymous sessions when the batch has no steelman nodes', async () => {
    const set = vi.fn();
    const plainNode = { id: 'n1', text: 'not a steelman' };
    await runSteelmanValidation([plainNode as never], () => ({ activeDebate: null }), set, 'accelerationist' as never, debate);
    expect(mockApi.checkAnonymousSession).not.toHaveBeenCalled();
    expect(mockApi.nliClassify).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('preserves an existing verdict when the anonymous check is skipped', async () => {
    mockApi.checkAnonymousSession.mockResolvedValue(true);
    const n = { ...node(), steelman_check: { verdict: 'diverges', reason: 'already checked' } };
    await runSteelmanValidation([n as never], get, vi.fn(), 'accelerationist' as never, debate);
    expect(n.steelman_check).toEqual({ verdict: 'diverges', reason: 'already checked' });
  });

  it('normalizes the target, checks only the ten most recent assertions, and records the best faithful match', async () => {
    mockApi.checkAnonymousSession.mockResolvedValue(false);
    const asserted = Array.from({ length: 12 }, (_, i) => `assertion ${i + 1}`);
    const store = makeStore(asserted);
    mockApi.nliClassify.mockResolvedValue({
      results: Array.from({ length: 10 }, (_, i) => ({ nli_entailment: i === 9 ? 0.9 : 0.1 })),
    });
    const n = node("The Safetyist's") as { text: string; steelman_of: string; steelman_check?: unknown };
    await runSteelmanValidation([n as never], store.get, store.set, 'accelerationist' as never, debate);
    expect(mockApi.nliClassify).toHaveBeenCalledWith(
      Array.from({ length: 10 }, (_, i) => ({ text_a: 'steelman text', text_b: `assertion ${i + 3}` })),
    );
    expect(n.steelman_check).toEqual({ verdict: 'faithful', max_entailment: 0.9, best_match: 'assertion 12' });
  });

  it('marks an unusable target and a target without assertions as unchecked without making an NLI request', async () => {
    mockApi.checkAnonymousSession.mockResolvedValue(false);
    const store = makeStore([]);
    Object.assign(store.state.activeDebate.commitments, { null: { asserted: ['not a camp target'] } });
    const invalid = node('AN-18') as { steelman_check?: unknown };
    const noAssertions = node() as { steelman_check?: unknown };
    await runSteelmanValidation([invalid as never, noAssertions as never], store.get, store.set, 'accelerationist' as never, debate);
    expect(mockApi.nliClassify).not.toHaveBeenCalled();
    expect(invalid.steelman_check).toEqual({ verdict: 'unchecked', reason: '"AN-18" is not a steelman target' });
    expect(noAssertions.steelman_check).toEqual({ verdict: 'unchecked', reason: 'Target has no recorded assertions yet' });
  });

  it('records a divergence transcript entry and its diagnostic payload', async () => {
    mockApi.checkAnonymousSession.mockResolvedValue(false);
    const addTranscriptEntry = vi.fn().mockReturnValue('entry-1');
    const store = makeStore(['a claim', 'another claim'], addTranscriptEntry);
    mockApi.nliClassify.mockResolvedValue({ results: [{ nli_entailment: 0.2 }, { nli_entailment: 0.3 }] });
    const n = node() as { text: string; steelman_check?: unknown };
    await runSteelmanValidation([n as never], store.get, store.set, 'accelerationist' as never, debate);
    expect(n.steelman_check).toEqual({ verdict: 'diverges', max_entailment: 0.3, best_match: 'another claim' });
    expect(addTranscriptEntry).toHaveBeenCalledWith({
      type: 'system',
      speaker: 'system',
      content: expect.stringContaining('max entailment: 0.30'),
      taxonomy_refs: [],
    });
    expect(store.set).toHaveBeenCalledWith(expect.objectContaining({
      activeDebate: expect.objectContaining({
        diagnostics: expect.objectContaining({
          entries: {
            'entry-1': {
              raw_response: JSON.stringify({ steelman_text: 'steelman text', target_pover: 'safetyist', max_entailment: 0.3, nli_results: [] }),
              model: 'nli',
            },
          },
        }),
      }),
    }));
  });

  it('keeps existing verdicts, marks other nodes unchecked, and warns when NLI fails', async () => {
    mockApi.checkAnonymousSession.mockResolvedValue(false);
    const failure = new Error('offline');
    mockApi.nliClassify.mockRejectedValue(failure);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = makeStore();
    const existing = { ...node(), steelman_check: { verdict: 'faithful', reason: 'prior result' } };
    const pending = node() as { steelman_check?: unknown };
    await runSteelmanValidation([existing as never, pending as never], store.get, store.set, 'accelerationist' as never, debate);
    expect(existing.steelman_check).toEqual({ verdict: 'faithful', reason: 'prior result' });
    expect(pending.steelman_check).toEqual({ verdict: 'unchecked', reason: 'NLI check failed this turn' });
    expect(warning).toHaveBeenCalledWith('[Steelman] NLI validation failed (non-blocking):', failure);
    expect(recorderMock.record).toHaveBeenCalledWith(expect.objectContaining({
      type: 'system.error',
      component: 'debate-store',
      level: 'warn',
      message: 'Steelman NLI validation failed',
      error: expect.objectContaining({ name: 'Error', message: 'Error: offline' }),
    }));
    expect(store.set).toHaveBeenCalledWith({ debateWarnings: ['Steelman validation skipped this turn'] });
    warning.mockRestore();
  });
});
