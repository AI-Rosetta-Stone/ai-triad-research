// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3727: each synthesis phase asks an Ollama model for JSON, and leaves every other backend's request as it was.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ generateText: vi.fn() }));
vi.mock('@bridge', () => ({ api: { generateText: h.generateText, onGenerateTextProgress: () => () => {} }, setActiveDebateId: vi.fn(), isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

await import('../store'); // the store first: the slices import each other through it
const { runSynthesisPipeline } = await import('./synthesisSlice');

const { BUILTIN_AI_CONTEXT } = await import('@lib/topic/browser');

const REPLY = JSON.stringify({
  areas_of_agreement: [{ point: 'p', povers: ['accelerationist', 'safetyist'] }],
  areas_of_disagreement: [{ point: 'q', positions: [{ pover: 'skeptic', stance: 's' }] }],
  argument_map: [{ claim: 'c', claimant: 'skeptic' }],
  preferences: [{ conflict: 'x', prevails: 'y' }],
});

/** The label and options of every request the three phases send to `model`. */
async function requestsFor(model: string) {
  const input = { camps: BUILTIN_AI_CONTEXT, topic: 'A topic', transcript: 'Skeptic: a claim.', model, registry: null };
  await runSynthesisPipeline((() => ({})) as never, vi.fn(), { id: 'd1' } as never, model, input as never, () => true);
  return h.generateText.mock.calls.map(c => c[4] as { purpose: string; jsonMode?: boolean });
}

describe('synthesis phases and JSON mode (t/3727)', () => {
  beforeEach(() => { h.generateText.mockReset(); h.generateText.mockResolvedValue({ text: REPLY }); });

  it('asks an Ollama model for JSON in all three phases', async () => {
    const sent = await requestsFor('ollama-gemma4-e4b-it-q4-k-m');
    expect(sent.map(o => o.purpose.split(':')[0])).toEqual(['Synthesis Phase 1', 'Synthesis Phase 2', 'Synthesis Phase 3']);
    expect(sent.map(o => o.jsonMode)).toEqual([true, true, true]);
  });

  it('sends nothing new for another backend', async () => {
    const sent = await requestsFor('gemini-3.5-flash-lite');
    expect(sent).toHaveLength(3);
    for (const options of sent) expect(options).not.toHaveProperty('jsonMode');
  });
});
