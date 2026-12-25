// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3180: a high estimate of one debate's model calls, made before anything is spent. Same shape as a setup step's plan
 * (`newTopic/run.ts`), so a caller prices both the same way. It is a bound, not a forecast: a real debate makes fewer.
 * It does not count a call that fails and is retried against an unavailable model.
 */
import { ActionableError } from './errors.js';
import type { PlannedCall } from './newTopic/types.js';

/** Calls of one kind, high side: measured on a stubbed debate whose every reply fails to parse (t/3180), then rounded up. */
export const PLAN_CALLS = { topic: 25, perSeat: 14, perRound: 20 } as const;
/** Tokens of one call, high side. The largest prompt in the 25 newest saved AI debates was about 31,000 (characters / 4; t/3294); a new topic's are smaller. */
export const PLAN_TOKENS = { inputTokens: 35_000, expectedOutputTokens: 1_500, maxOutputTokens: 16_384 } as const;

export interface DebatePlanInput { seats: readonly string[]; rounds: number; model: string; adaptive?: boolean; exploreFirst?: boolean }

export function planDebate(input: DebatePlanInput): PlannedCall[] {
  if (input.adaptive || input.exploreFirst) {
    throw new ActionableError({
      goal: 'Estimate a debate before running it',
      problem: 'an adaptive or explore-first debate has no fixed number of rounds, so it has no estimate',
      location: 'lib/debate/debatePlan.ts planDebate',
      nextSteps: ['Run it with fixed rounds: set "rounds" and leave useAdaptiveStaging and exploreFirst off.'],
      code: 'plan_needs_fixed_rounds',
    });
  }
  const calls = (part: string, count: number): PlannedCall[] => Array.from({ length: count }, () => ({ part, model: input.model, ...PLAN_TOKENS }));
  return [
    ...calls('topic', PLAN_CALLS.topic),
    ...input.seats.flatMap(seat => calls(`opening:${seat}`, PLAN_CALLS.perSeat)),
    ...Array.from({ length: input.rounds }, (_, i) => calls(`round:${i + 1}`, PLAN_CALLS.perRound)).flat(),
  ];
}
