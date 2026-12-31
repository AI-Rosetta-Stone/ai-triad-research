// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { DebateEngineInternals, DebateConfig } from './internals.js';
import { isCompactModel } from '../prompts.js';
import { BillingFailureError, detectBillingFailure } from '../billingFailure.js';
import type { DebateSession } from '../types/session.js';
import { currentModelId, type ModelRegistry } from '../../ai-client/registry.js';

export function modelTierRank(model: string): number {
  const m = model.toLowerCase();
  if (isCompactModel(m)) return 1;
  if (m.includes('flash')) return 2;
  if (m.includes('haiku') || m.includes('deepseek')) return 3;
  if (m.includes('sonnet') || m.includes('llama')) return 3;
  if (m.includes('opus') || m.includes('pro')) return 4;
  return 3;
}

/**
 * t/3872: the config with every retired model id replaced by the one that will run, so that the session, its fingerprint and the
 * calibration row record that model. The caller's config is left as it was.
 */
export function withRunningModels(config: DebateConfig, registry: ModelRegistry): DebateConfig {
  if (!registry?.retiredModels) return config;
  const running = (id: string | undefined) => (id ? currentModelId(registry, id) : id);
  const each = <T extends object>(models: T | undefined): T | undefined =>
    models && (Object.fromEntries(Object.entries(models as Record<string, string | undefined>).map(([key, id]) => [key, running(id)])) as T);
  return {
    ...config,
    model: currentModelId(registry, config.model),
    ...(config.evaluatorModel ? { evaluatorModel: running(config.evaluatorModel) } : {}),
    ...(config.stageModels ? { stageModels: each(config.stageModels) } : {}),
    ...(config.speakerModels ? { speakerModels: each(config.speakerModels) } : {}),
    ...(config.utilityModels ? { utilityModels: each(config.utilityModels) } : {}),
  };
}

/** t/3882: a resume of a debate saved with a model that is retired now finishes on the replacement.
 *  Record that in `speaker_model_failovers`, keyed by where the debate names the model (speaker id,
 *  `debate_model`, `evaluator_model`, `stage_models.<stage>`), so the row stays out of the replication
 *  set. The saved fingerprint is not rewritten. */
export function markRetiredModels(
  saved: Pick<DebateSession, 'debate_model' | 'evaluator_model' | 'speaker_models' | 'stage_models' | 'speaker_model_failovers'>,
  registry: ModelRegistry,
  warn: (error: Error, recovery: string) => void,
): void {
  if (!registry?.retiredModels) return;
  const named: [string, string | undefined][] = [
    ['debate_model', saved.debate_model],
    ['evaluator_model', saved.evaluator_model],
    ...Object.entries(saved.speaker_models ?? {}),
    ...Object.entries(saved.stage_models ?? {}).map(([stage, id]): [string, string] => [`stage_models.${stage}`, id]),
  ];
  const changed: Record<string, string> = {};
  for (const [where, id] of named) {
    const runs = id ? currentModelId(registry, id) : id;
    if (runs && runs !== id) changed[where] = runs;
  }
  if (Object.keys(changed).length === 0) return;
  saved.speaker_model_failovers = { ...saved.speaker_model_failovers, ...changed };
  warn(new Error(`Models this debate was saved with are retired: ${JSON.stringify(changed)}`),
    'Finishing on the replacements. The debate is marked model-mixed and left out of the replication set');
}

export function resolveStageModel(engine: DebateEngineInternals, key: keyof NonNullable<DebateConfig['stageModels']>): string {
  return engine.config.stageModels?.[key] ?? engine.config.model;
}

export function recordRateLimit(engine: DebateEngineInternals): void {
  engine._lastRateLimitTime = Date.now();
  engine._rateLimitBackoffMs = Math.min(
    Math.max(engine._rateLimitBackoffMs * 2, 15_000),
    120_000,
  );
}

/**
 * Bookkeeping for a failed model call; returns the error the caller should rethrow (t/1551). A rate limit starts the
 * backoff. A billing failure is recorded ONCE on the engine and replaced by one clear BillingFailureError, so the
 * next checkAborted stops the debate instead of issuing calls that cannot succeed.
 */
export function noteCallFailure(engine: DebateEngineInternals, err: unknown): unknown {
  if (isRateLimitError(err)) recordRateLimit(engine);
  const billing = detectBillingFailure(err);
  if (!billing) return err;
  const failure = new BillingFailureError(billing, err);
  // With a fallback chain configured, failover to another model may still succeed: classify the error but do not
  // stop the debate. Without one, nothing can succeed on this backend, so stop at the next checkAborted.
  if (!engine.config.fallbackChain?.length) engine._billingFailure ??= failure;
  return engine._billingFailure ?? failure;
}

export function clearRateLimitBackoff(engine: DebateEngineInternals): void {
  if (engine._rateLimitBackoffMs > 0) {
    engine._rateLimitBackoffMs = Math.floor(engine._rateLimitBackoffMs / 2);
    if (engine._rateLimitBackoffMs < 2_000) {
      engine._rateLimitBackoffMs = 0;
      engine._lastRateLimitTime = 0;
    }
  }
}

export function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('429') || /rate[_ -]?limit/i.test(msg);
}

export function resolveModelForSpeaker(engine: DebateEngineInternals, speaker: string): string {
  return engine.config.speakerModels?.[speaker] ?? engine.config.model;
}

export function buildFailoverChain(engine: DebateEngineInternals, primaryModel: string): string[] {
  const chain = [primaryModel];
  if (engine.config.fallbackChain) {
    for (const m of engine.config.fallbackChain) {
      if (!chain.includes(m)) chain.push(m);
    }
  }
  if (!chain.includes(engine.config.model)) chain.push(engine.config.model);
  if (engine.config.maxModelId) {
    const maxRank = modelTierRank(engine.config.maxModelId);
    return chain.filter(m => modelTierRank(m) <= maxRank);
  }
  return chain;
}
