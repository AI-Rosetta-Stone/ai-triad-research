// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3728: a synthesis run again must not send a finished step again. Kept steps are found by the exact prompt, so this uses the
// real store, save, crux sweep and prompt builders (not storeTestHarness, which replaces the prompts with fixed strings).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ generateText: vi.fn(), saveDebateSession: vi.fn() }));
vi.mock('@bridge', () => ({
  api: new Proxy({ generateText: h.generateText, saveDebateSession: h.saveDebateSession, onGenerateTextProgress: () => () => {} } as Record<string, unknown>, {
    get: (target, name: string) => target[name] ?? (name === 'then' ? undefined : async () => ({})),
  }),
  setActiveDebateId: vi.fn(),
  isElectronMode: () => true,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const { useDebateStore } = await import('../store');
const { resetFinishedSteps } = await import('@lib/debate/synthesisFinishedSteps');

const EXTRACT = JSON.stringify({
  areas_of_agreement: [{ point: 'Keep a public incident log.', povers: ['accelerationist', 'safetyist'] }],
  areas_of_disagreement: [{ point: 'How long approval may take.', positions: [{ pover: 'skeptic', stance: 'Require data first.' }] }],
});
const OTHER = JSON.stringify({ argument_map: [{ claim: 'c', claimant: 'skeptic' }], preferences: [{ conflict: 'x', prevails: 'y' }] });

const statement = (id: string, speaker: string, content: string) => ({ id, type: 'statement', speaker, content, taxonomy_refs: [], timestamp: '2026-12-29T00:00:00.000Z' });
const debate = () => ({
  id: 'rerun-1',
  title: 'Delivery robots',
  created_at: '2026-12-29T00:00:00.000Z',
  updated_at: '2026-12-29T00:00:00.000Z',
  phase: 'debate',
  source_type: 'topic',
  topic: { original: 'Delivery robots', refined: null, final: 'Should a city allow sidewalk delivery robots?' },
  active_povers: ['accelerationist', 'safetyist', 'skeptic'],
  transcript: [
    statement('S1', 'accelerationist', 'Allow them now; incident reports will catch problems.'),
    statement('S2', 'safetyist', 'Permit, speed cap and a public incident log first.'),
    statement('S3', 'skeptic', 'The claimed benefits are unproven.'),
  ],
  argument_network: { nodes: [], edges: [] },
  // Still `identified`, so the first run's sweep changes it before the prompt is built.
  crux_tracker: [{ id: 'crux-1', description: 'Whether approval should be automatic', identified_turn: 2, state: 'identified', history: [], attacking_claim_ids: [], speakers_involved: ['accelerationist', 'safetyist'], last_computed_strength: 0.5 }],
});

const prompts = (phase: string) => h.generateText.mock.calls.filter(c => (c[4] as { purpose?: string } | undefined)?.purpose?.startsWith(phase)).map(c => c[0] as string);
let cutPhase2 = true;

beforeEach(() => {
  resetFinishedSteps();
  cutPhase2 = true;
  h.saveDebateSession.mockReset().mockResolvedValue(undefined);
  h.generateText.mockReset().mockImplementation(async (_prompt: string, _model: string, _t: unknown, _temp: unknown, opts?: { purpose?: string }) => {
    if (opts?.purpose?.startsWith('Synthesis Phase 1')) return { text: EXTRACT, stopReason: 'end_turn' };
    if (opts?.purpose?.startsWith('Synthesis Phase 2') && cutPhase2) return { text: '{"argument_map": [', stopReason: 'max_tokens' };
    return { text: OTHER, stopReason: 'end_turn' };
  });
  useDebateStore.setState({ activeDebate: debate() as never, debateError: null });
});

describe('synthesis run again after a failed step (t/3728)', () => {
  it('does not send step 1 again, and uses its kept reply', async () => {
    await useDebateStore.getState().requestSynthesis();
    expect(useDebateStore.getState().debateError).toBeTruthy();
    expect(h.saveDebateSession).toHaveBeenCalled();
    expect(prompts('Synthesis Phase 1')).toHaveLength(1);
    expect(prompts('Synthesis Phase 2').length).toBeGreaterThan(0);

    cutPhase2 = false;
    await useDebateStore.getState().requestSynthesis();

    expect(prompts('Synthesis Phase 1')).toHaveLength(1);
    const concluding = useDebateStore.getState().activeDebate!.transcript.find(e => e.type === 'concluding');
    expect(concluding?.content).toContain('Keep a public incident log.');
  });
});
