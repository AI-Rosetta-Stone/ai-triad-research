// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3192: the shapes the command script's lines must have before they reach a screen. PowerShell writes a stage as a
// number and the app names it by the StageId string.

import { z } from 'zod';
import { STAGE_IDS } from '../../../../lib/topic/setupSchema.js';
import { TOPIC_ERROR_CODES, type TopicCallPlan, type TopicProgressEvent, type TopicStepResult } from '../../shared/topicSetupContract.js';

const stage = z.preprocess((v) => (typeof v === 'number' ? String(v) : v), z.enum(STAGE_IDS));
const status = z.enum(['Completed', 'Partial', 'Cancelled', 'BudgetStop', 'Failed']);
const count = z.number().nonnegative();
const name = z.string().max(100);

const progress = z.discriminatedUnion('event', [
  z.object({ event: z.literal('start'), command: name, stage, totalCalls: count }),
  z.object({ event: z.literal('call'), n: count, of: count, part: z.string().max(500) }),
  z.object({ event: z.literal('callDone'), n: count, costUsd: count }),
  z.object({ event: z.literal('end'), status }),
]);

// PowerShell sends a list of one as the bare item, and an empty one as null (New-RSTopicError, t/3192).
const nextSteps = z.preprocess((v) => (typeof v === 'string' ? [v] : v ?? []), z.array(z.string().max(1_000)).max(20));

const failure = z.object({
  code: z.enum(TOPIC_ERROR_CODES),
  goal: z.string().max(2_000),
  problem: z.string().max(2_000),
  location: z.string().max(500),
  nextSteps,
});

const step = z.object({
  command: name,
  stage: stage.nullish(),
  status,
  calls: count,
  costUsd: count,
  done: z.array(z.string().max(2_000)).max(500),
  remaining: z.array(z.string().max(2_000)).max(500),
  result: z.unknown().optional(),
  error: failure.nullish(),
  budgetUsd: count.nullish(),
  spentUsd: count.nullish(),
  projectedUsd: count.nullish(),
});

const plan = z.object({
  calls: count,
  parts: z.array(z.object({ part: z.string().max(500), model: z.string().max(200), inputTokens: count, expectedOutputTokens: count, maxOutputTokens: count })).max(200),
  costUsdLow: count,
  costUsdHigh: count,
  budgetUsd: count,
  spentUsd: count,
  withinBudget: z.boolean(),
});

const withoutNulls = (v: object) => Object.fromEntries(Object.entries(v).filter(([, value]) => value !== null && value !== undefined));

export function readProgress(value: unknown): TopicProgressEvent | null {
  const read = progress.safeParse(value);
  return read.success ? (read.data as TopicProgressEvent) : null;
}

export function readStep(value: unknown, command: string): TopicStepResult | null {
  const read = step.safeParse(value);
  return read.success && read.data.command === command ? (withoutNulls(read.data) as unknown as TopicStepResult) : null;
}

export function readPlan(value: unknown): TopicCallPlan | null {
  const read = plan.safeParse(value);
  return read.success ? read.data : null;
}
