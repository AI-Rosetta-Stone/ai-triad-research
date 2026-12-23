// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1895 (Quality pins 2-4): the usage-id path of runSynthesisPhases, a claim id that repeats in one sentence, and the cleanup tool's
// replace-everywhere and empty-Phase-1 detection.
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const usage = vi.hoisted(() => ({ model: 'claude-sonnet-5-5', calls: [] as unknown[][], replies: [] as { text: string; stopReason?: string }[] }));
vi.mock('../ai-client/usageRegistry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai-client/usageRegistry.js')>()),
  getUsage: vi.fn(() => ({ model: usage.model })),
  callByUsage: vi.fn(async (...args: unknown[]) => { usage.calls.push(args); return usage.replies.shift() ?? { text: '{}', stopReason: 'end_turn' }; }),
}));
import { runSynthesisPhases } from './synthesisPhases.js';
import { cleanReaderText } from './synthesisReaderText.js';
import { carryChangesIntoContent, scanDebate } from './synthesisReaderTextCli.js';
import type { UsageCallDeps } from '../ai-client/usageRegistry.js';
import type { ModelRegistry } from '../ai-client/registry.js';

// A registry where a claude model is limited to 32,000 and a gemini model to 65,536 (the usage's model and input.model differ on purpose).
const registry = {
  models: [{ id: 'claude-sonnet-5-5', backend: 'claude' }, { id: 'gemini-3.1-flash', backend: 'gemini' }],
  capabilityDefaults: { claude: { maxOutputTokens: 32_000 }, gemini: { maxOutputTokens: 65_536 } },
} as unknown as ModelRegistry;
const input = { camps: BUILTIN_AI_CONTEXT, topic: 'Is AI good?', transcript: 'Safetyist: x', audience: 'policymakers', model: 'gemini-3.1-flash', registry } as unknown as Parameters<typeof runSynthesisPhases>[0];
const deps = { repoRoot: 'repo' } as unknown as UsageCallDeps;
const neverGenerate = vi.fn(async () => { throw new Error('the usage path must not use generate'); });

describe('runSynthesisPhases with usageDeps (Quality pin 2)', () => {
  beforeEach(() => { usage.calls.length = 0; usage.replies.length = 0; usage.model = 'claude-sonnet-5-5'; neverGenerate.mockClear(); });

  it("budgets by the usage's own model (not input.model), sends maxTokens, and records the stop reason", async () => {
    usage.replies.push({ text: '{}', stopReason: 'end_turn' });
    const r = await runSynthesisPhases(input, neverGenerate, undefined, undefined, undefined, 1, deps);
    expect(neverGenerate).not.toHaveBeenCalled();
    expect(usage.calls).toHaveLength(1);
    expect(usage.calls[0][0]).toBe('synthesis.extract');
    expect(usage.calls[0][3]).toEqual({ maxTokens: 24_576 });
    expect(r.stopReasons['synthesis.extract']).toBe('end_turn');
  });

  it("the retry uses the usage model's ceiling: a claude usage under a gemini input is capped at 32,000, not 49,152", async () => {
    usage.replies.push({ text: '{"areas_of_agreement":[', stopReason: 'max_tokens' }, { text: '{}', stopReason: 'end_turn' });
    const r = await runSynthesisPhases(input, neverGenerate, undefined, undefined, undefined, 1, deps);
    expect(usage.calls.map(c => c[3])).toEqual([{ maxTokens: 24_576 }, { maxTokens: 32_000 }]);
    expect(r.stopReasons['synthesis.extract']).toBe('end_turn');
  });

  it('a usage model with no known ceiling sends no maxTokens, even when input.model has one', async () => {
    usage.model = 'some-other-model';
    await runSynthesisPhases(input, neverGenerate, undefined, undefined, undefined, 1, deps);
    expect(usage.calls[0][3]).toBeUndefined();
  });

  it('a second cut-off fails the phase', async () => {
    usage.replies.push({ text: '{"a":[', stopReason: 'max_tokens' }, { text: '{"a":[', stopReason: 'max_tokens' });
    await expect(runSynthesisPhases(input, neverGenerate, undefined, undefined, undefined, 1, deps)).rejects.toThrow(/cut off/);
  });
});

describe('a claim id that repeats in one sentence keeps one wording (Quality pin 3)', () => {
  it('C9 attacks C3 and C9 stands', () => {
    const camp: Record<string, string> = { C9: 'Safetyist', C3: 'Skeptic' };
    expect(cleanReaderText('C9 attacks C3 and C9 stands.', id => camp[id]).text)
      .toBe("The Safetyist's claim attacks the Skeptic's claim and the Safetyist's claim stands.");
  });
});

describe('the cleanup tool (Quality pin 4)', () => {
  it('replaces the old text at EVERY place the markdown holds it', () => {
    const md = 'A: Old text.\n\nB: Old text.\n\nC: Old text.';
    expect(carryChangesIntoContent(md, [{ before: 'Old text.', after: 'New.' }]).text).toBe('A: New.\n\nB: New.\n\nC: New.');
  });

  it('empty-Phase-1 detection: false when the disagreement list is present, false without preferences, true only for empty list plus preferences', () => {
    const d = (areas: unknown, prefs: unknown) => ({
      id: 'x', transcript: [{ type: 'concluding', content: 'c', metadata: { synthesis: { areas_of_disagreement: areas, preferences: prefs, argument_map: [] } } }],
    });
    expect(scanDebate(d([{ point: 'p' }], [{ conflict: 'k' }]), false).emptyPhase1WithPreferences).toBe(false);
    expect(scanDebate(d([], []), false).emptyPhase1WithPreferences).toBe(false);
    expect(scanDebate(d([], [{ conflict: 'k' }]), false).emptyPhase1WithPreferences).toBe(true);
  });
});
