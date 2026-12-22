// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { deriveDebateConfig } from './inquiryConfig.js';
import { DebateEngine } from './debateEngine.js';
import { createMockAdapter, createMinimalTaxonomy } from './debateEngine.testHelpers.js';
import { loadProvisionalWeights } from './phaseTransitions.js';
import { DEFAULT_TEMPERATURE } from '../ai-client/defaults.js';
import { EVALUATOR_TEMPERATURE } from './debateConfig.js';
import type { ModelRegistry } from '../ai-client/registry.js';
import type { InquiryRequest } from '../inquiry/index.js';
import { ActionableError } from './errors.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the engine's topic
// ── Fixture helpers ──────────────────────────────────────────────────────────

function makeRegistry(overrides: Partial<ModelRegistry> = {}): ModelRegistry {
  return {
    backends: [{ id: 'gemini', label: 'Gemini' }, { id: 'claude', label: 'Claude' }],
    models: [
      { id: 'gemini-3.5-flash-lite', apiModelId: 'gemini-3.5-flash-lite', label: 'Gemini Flash Lite', backend: 'gemini' },
      { id: 'gemini-3.1-pro-preview', apiModelId: 'gemini-3.1-pro-preview', label: 'Gemini Pro', backend: 'gemini' },
      { id: 'claude-haiku-4-5', apiModelId: 'claude-haiku-4-5-20251001', label: 'Claude Haiku', backend: 'claude' },
      { id: 'claude-sonnet-4-6', apiModelId: 'claude-sonnet-4-6', label: 'Claude Sonnet', backend: 'claude' },
    ],
    debateTiers: {
      basic:    { gemini: 'gemini-3.5-flash-lite', claude: 'claude-haiku-4-5' },
      advanced: { gemini: 'gemini-3.1-pro-preview', claude: 'claude-sonnet-4-6' },
    },
    ...overrides,
  };
}

function makeRequest(overrides: Partial<InquiryRequest> = {}): InquiryRequest {
  return {
    question: 'What are the safety risks of autonomous AI systems?',
    fidelity: 'standard',
    ...overrides,
  };
}

// ── Fidelity profiles ────────────────────────────────────────────────────────

describe('deriveDebateConfig — fidelity profiles', () => {
  it('quick: tight pacing, maxTotalRounds=8, callBudget=120', () => {
    const { config, derivation } = deriveDebateConfig(makeRequest({ fidelity: 'quick' }), makeRegistry());
    expect(config.pacing).toBe('tight');
    expect(config.maxTotalRounds).toBe(8);
    expect(config.rounds).toBe(2);
    expect(config.responseLength).toBe('brief');
    expect(config.useAdaptiveStaging).toBe(false);
    expect(derivation.callBudget).toBe(120);   // 8 × 15
    expect(derivation.fidelity).toBe('quick');
  });

  it('standard: moderate pacing, maxTotalRounds=16, callBudget=240', () => {
    const { config, derivation } = deriveDebateConfig(makeRequest({ fidelity: 'standard' }), makeRegistry());
    expect(config.pacing).toBe('moderate');
    expect(config.maxTotalRounds).toBe(16);
    expect(config.rounds).toBe(4);
    expect(config.responseLength).toBe('medium');
    expect(config.useAdaptiveStaging).toBe(true);
    expect(derivation.callBudget).toBe(240);  // 16 × 15
    expect(derivation.fidelity).toBe('standard');
  });

  it('deep: thorough pacing, maxTotalRounds=20, callBudget=300', () => {
    const { config, derivation } = deriveDebateConfig(makeRequest({ fidelity: 'deep' }), makeRegistry());
    expect(config.pacing).toBe('thorough');
    expect(config.maxTotalRounds).toBe(20);
    expect(config.rounds).toBe(6);
    expect(config.responseLength).toBe('detailed');
    expect(config.useAdaptiveStaging).toBe(true);
    expect(derivation.callBudget).toBe(300);  // 20 × 15
    expect(derivation.fidelity).toBe('deep');
  });
});

// ── Displayed budget vs. enforced ceiling (t/4598) ───────────────────────────
// The PI reported a run truncated at 150 calls while the Ask form showed a 240 budget for
// Standard. Design traced it to the hypothesis that maxTotalRounds derived here might not be
// reaching the engine that actually enforces the ceiling (phaseTransitions.ts). The tests above
// only check deriveDebateConfig's own output in isolation — they'd stay green even if the
// multiplier or the wiring drifted, because 120/240/300 are hardcoded expectations computed the
// same way the production constant was. These tests instead build a REAL DebateEngine from
// deriveDebateConfig's output and read the actual ceiling phaseTransitions.ts would enforce
// (config.maxTotalRounds * the SAME calibration-config.json multiplier it reads), for every
// fidelity — closing the loop end to end rather than comparing two copies of the same arithmetic.
describe('deriveDebateConfig — displayed budget equals the enforced ceiling, end to end (t/4598)', () => {
  it.each([
    ['quick', 8] as const,
    ['standard', 16] as const,
    ['deep', 20] as const,
  ])('%s: derivation.callBudget equals the ceiling the real engine enforces (maxTotalRounds=%d)', (fidelity, expectedMaxTotalRounds) => {
    const { config, derivation } = deriveDebateConfig(makeRequest({ fidelity }), makeRegistry());
    expect(config.maxTotalRounds).toBe(expectedMaxTotalRounds);

    // Build the real engine the inquiry pipeline would run against (lib/debate/headlessRunner.ts),
    // and read the maxTotalRounds phaseTransitions.ts actually reads at runtime
    // (engine._adaptiveConfig, not engine.config — see debateEngine.ts's useAdaptiveStaging init).
    const engine = new DebateEngine(config, createMockAdapter(), createMinimalTaxonomy(), BUILTIN_AI_CONTEXT);
    (engine as unknown as { initSession: () => void }).initSession();
    const enforcedMaxTotalRounds = config.useAdaptiveStaging
      ? (engine as unknown as { _adaptiveConfig: { maxTotalRounds: number } })._adaptiveConfig.maxTotalRounds
      : (engine as unknown as { config: { maxTotalRounds: number } }).config.maxTotalRounds;
    const enforcedCeiling = enforcedMaxTotalRounds * loadProvisionalWeights().budget.hard_multiplier;

    expect(enforcedCeiling).toBe(derivation.callBudget);
  });
});

// ── Debater-only temperature (t/4771) ────────────────────────────────────────
// TL decision (t/4771#2): temperature applies to the debaters only, never the evaluator
// (verdicts stay repeatable). Stamped into derivation.temperature as the EFFECTIVE value
// always — the default included — so a reader can tell "default" from "unknown" on old
// results that predate this field (schema keeps it optional).
describe('deriveDebateConfig — debater-only temperature (t/4771)', () => {
  it('passes a requested temperature through to config.temperature', () => {
    const { config } = deriveDebateConfig(makeRequest({ temperature: 1.4 }), makeRegistry());
    expect(config.temperature).toBe(1.4);
  });

  it('defaults config.temperature to DEFAULT_TEMPERATURE when the request omits it', () => {
    const { config } = deriveDebateConfig(makeRequest(), makeRegistry());
    expect(config.temperature).toBe(DEFAULT_TEMPERATURE);
  });

  it('stamps derivation.temperature with the requested value when set', () => {
    const { derivation } = deriveDebateConfig(makeRequest({ temperature: 0.2 }), makeRegistry());
    expect(derivation.temperature).toBe(0.2);
  });

  it('stamps derivation.temperature with the effective default when the request omits it', () => {
    const { derivation } = deriveDebateConfig(makeRequest(), makeRegistry());
    expect(derivation.temperature).toBe(DEFAULT_TEMPERATURE);
  });

  it('derivation.temperature always equals config.temperature — no drift between the two', () => {
    for (const temperature of [undefined, 0, 0.7, 1.4, 2]) {
      const { config, derivation } = deriveDebateConfig(makeRequest({ temperature }), makeRegistry());
      expect(derivation.temperature).toBe(config.temperature);
    }
  });

  it('a requested temperature reaches the debater generation path (engine.config.temperature), ' +
    'and the evaluator keeps its own separate fixed constant', () => {
    const { config } = deriveDebateConfig(makeRequest({ temperature: 1.8 }), makeRegistry());
    const engine = new DebateEngine(config, createMockAdapter(), createMinimalTaxonomy(), BUILTIN_AI_CONTEXT);
    // debateEngine.ts's debater-facing generate() reads exactly this field (`this.config.temperature
    // ?? DEFAULT_TEMPERATURE`) — asserting on the real constructed engine's config, not a copy.
    expect((engine as unknown as { config: { temperature?: number } }).config.temperature).toBe(1.8);
    // The evaluator stage reads EVALUATOR_TEMPERATURE, a module-level constant never set from
    // config — proving there's no path by which a debater override could reach it.
    expect(EVALUATOR_TEMPERATURE).not.toBe(1.8);
  });
});

// ── Phase-bound overrides (t/4753) ───────────────────────────────────────────
// PI report: Standard/Deep Ask a Question debates always force-exit on the shared
// calibration-config.json's phase_bounds (confrontation/argumentation/concluding max =
// 2/2/1) before convergence ever fires, because argumentation's min EQUALS its max there
// (phaseTransitions.ts:566 clamps the effective min to min(sharedMin, effectiveMax), so
// min==max==2 leaves no window at all). TL-approved values, t/4753#2.
describe('deriveDebateConfig — phase-bound overrides (t/4753)', () => {
  it('quick carries no phaseBoundsOverride — unchanged from the shared default', () => {
    const { config } = deriveDebateConfig(makeRequest({ fidelity: 'quick' }), makeRegistry());
    expect(config.phaseBoundsOverride).toBeUndefined();
  });

  it('standard overrides to 2/6/2', () => {
    const { config } = deriveDebateConfig(makeRequest({ fidelity: 'standard' }), makeRegistry());
    expect(config.phaseBoundsOverride).toEqual({
      maxConfrontationRounds: 2, maxArgumentationRounds: 6, maxConcludingRounds: 2,
    });
  });

  it('deep overrides to 3/10/2', () => {
    const { config } = deriveDebateConfig(makeRequest({ fidelity: 'deep' }), makeRegistry());
    expect(config.phaseBoundsOverride).toEqual({
      maxConfrontationRounds: 3, maxArgumentationRounds: 10, maxConcludingRounds: 2,
    });
  });

  it.each([['standard'] as const, ['deep'] as const])(
    '%s: argumentation max exceeds the shared min, opening a real convergence window',
    (fidelity) => {
      const { config } = deriveDebateConfig(makeRequest({ fidelity }), makeRegistry());
      const sharedMin = loadProvisionalWeights().phase_bounds.min_argumentation_rounds;
      expect(config.phaseBoundsOverride!.maxArgumentationRounds).toBeGreaterThan(sharedMin);
    },
  );

  it('maxTotalRounds and callBudget are unaffected by the phase-bound override', () => {
    const { config, derivation } = deriveDebateConfig(makeRequest({ fidelity: 'standard' }), makeRegistry());
    expect(config.maxTotalRounds).toBe(16);
    expect(derivation.callBudget).toBe(240);
  });
});

// ── Model resolution ─────────────────────────────────────────────────────────

describe('deriveDebateConfig — model resolution', () => {
  it('uses gemini tier default when no override', () => {
    const { config, derivation } = deriveDebateConfig(makeRequest({ fidelity: 'standard' }), makeRegistry());
    expect(config.model).toBe('gemini-3.5-flash-lite');
    expect(config.stageModels?.evaluator).toBe('gemini-3.5-flash-lite');
    expect(derivation.models['debaters']).toBe('gemini-3.5-flash-lite');
    expect(derivation.models['evaluator']).toBe('gemini-3.5-flash-lite');
  });

  it('deep fidelity uses advanced tier model', () => {
    const { config } = deriveDebateConfig(makeRequest({ fidelity: 'deep' }), makeRegistry());
    expect(config.model).toBe('gemini-3.1-pro-preview');
  });

  it('honors debaters override and stamps it in derivation', () => {
    const req = makeRequest({ models: { debaters: 'claude-sonnet-4-6' } });
    const { config, derivation } = deriveDebateConfig(req, makeRegistry());
    expect(config.model).toBe('claude-sonnet-4-6');
    expect(derivation.models['debaters']).toBe('claude-sonnet-4-6');
  });

  it('honors evaluator override independently of debaters', () => {
    const req = makeRequest({ models: { debaters: 'gemini-3.5-flash-lite', evaluator: 'claude-sonnet-4-6' } });
    const { config, derivation } = deriveDebateConfig(req, makeRegistry());
    expect(config.model).toBe('gemini-3.5-flash-lite');
    expect(config.stageModels?.evaluator).toBe('claude-sonnet-4-6');
    expect(derivation.models['evaluator']).toBe('claude-sonnet-4-6');
  });

  it('throws ActionableError for unregistered debaters model', () => {
    const req = makeRequest({ models: { debaters: 'not-a-real-model-xyz' } });
    expect(() => deriveDebateConfig(req, makeRegistry())).toThrow(ActionableError);
  });

  it('throws ActionableError for unregistered evaluator model', () => {
    const req = makeRequest({ models: { evaluator: 'bogus-model' } });
    expect(() => deriveDebateConfig(req, makeRegistry())).toThrow(ActionableError);
  });
});

// ── Config shape ─────────────────────────────────────────────────────────────

describe('deriveDebateConfig — config shape', () => {
  it('always sets topic from question', () => {
    const question = 'Is AGI a realistic near-term possibility?';
    const { config } = deriveDebateConfig(makeRequest({ question }), makeRegistry());
    expect(config.topic).toBe(question);
  });

  it('always activates all three debaters', () => {
    const { config } = deriveDebateConfig(makeRequest(), makeRegistry());
    expect(config.activePovers).toEqual(['accelerationist', 'safetyist', 'skeptic']);
  });

  it('derivation.rounds matches config.rounds', () => {
    const { config, derivation } = deriveDebateConfig(makeRequest(), makeRegistry());
    expect(derivation.rounds).toBe(config.rounds);
  });

  it('callsUsed and costUsd are absent from fresh derivation', () => {
    const { derivation } = deriveDebateConfig(makeRequest(), makeRegistry());
    expect(derivation.callsUsed).toBeUndefined();
    expect(derivation.costUsd).toBeUndefined();
  });
});

// ── seat_tags from tagSelection (t/3965) ─────────────────────────────────────

describe('deriveDebateConfig — seat_tags', () => {
  it('seat_tags absent when no tagSelection in request', () => {
    const { config } = deriveDebateConfig(makeRequest(), makeRegistry());
    expect(config.seat_tags).toBeUndefined();
  });

  it('seat_tags set for named pov only when tagSelection provided', () => {
    const req = makeRequest({ tagSelection: { pov: 'safetyist', tag: 'alignment', mode: 'scope' } });
    const { config } = deriveDebateConfig(req, makeRegistry());
    expect(config.seat_tags).toBeDefined();
    expect(config.seat_tags!['safetyist']).toEqual({ pov_tag: 'alignment', tag_mode: 'scope' });
    // Other seats not set
    expect(config.seat_tags!['accelerationist']).toBeUndefined();
    expect(config.seat_tags!['skeptic']).toBeUndefined();
  });

  it('seat_tags pov_tag and tag_mode match tagSelection values', () => {
    const req = makeRequest({ tagSelection: { pov: 'skeptic', tag: 'capabilities', mode: 'prioritize' } });
    const { config } = deriveDebateConfig(req, makeRegistry());
    expect(config.seat_tags!['skeptic']).toEqual({ pov_tag: 'capabilities', tag_mode: 'prioritize' });
  });
});

describe('deriveDebateConfig — no silent reframe (t/284 item 1)', () => {
  it('sets wisdomAutoReframe: false so the user question stays topic.final', () => {
    const { config } = deriveDebateConfig(makeRequest(), makeRegistry());
    expect(config.wisdomAutoReframe).toBe(false);
  });
});

// t/284 (TL p/32#134): an earlier calibration loop split a multi-line question on line breaks. This
// shows the product's own derivation does not.
describe('deriveDebateConfig — a multi-line question stays one question (t/284)', () => {
  const MULTI_LINE_QUESTION = 'A large frontier developer shall retain records pertaining to:\n(i) A catastrophic risk;\n(ii) A critical safety incident; or\n(iii) The developer\u2019s compliance with this law.';

  it('uses the whole question, line breaks included, as the debate topic', () => {
    const { config } = deriveDebateConfig(makeRequest({ question: MULTI_LINE_QUESTION }), makeRegistry());
    expect(config.topic).toBe(MULTI_LINE_QUESTION);
    expect(config.topic.split('\n')).toHaveLength(4);
  });
});

describe('deriveDebateConfig — ArCo anchoring (t/284 item 2)', () => {
  it('sets anchorToResolution: true so resolution anchoring runs for every inquiry', () => {
    const { config } = deriveDebateConfig(makeRequest(), makeRegistry());
    expect(config.anchorToResolution).toBe(true);
  });
});
