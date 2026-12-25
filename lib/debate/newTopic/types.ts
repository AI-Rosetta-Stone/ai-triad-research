// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3176: the five model steps that set up a new topic (contract t/3150#10): their inputs, their reply and their error codes.

import { z } from 'zod';
import { CAMP_KEY, CAMP_PREFIX, CAMP_ROLES, TOPIC_LIMITS, plainText } from '../../topic/schema.js';

export const STEPS = ['issue', 'subtopics', 'camps', 'seeds', 'personas'] as const;
export type StepName = (typeof STEPS)[number];

export const ERROR_CODES = ['input_invalid', 'no_key', 'offline', 'provider_refused', 'bad_answer'] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface StepError { code: ErrorCode; goal: string; problem: string; location: string; nextSteps: string[] }
export interface CallRecord { part: string; model: string; inputTokens: number; outputTokens: number }
export interface PlannedCall { part: string; model: string; inputTokens: number; expectedOutputTokens: number; maxOutputTokens: number }

export interface StepReply {
  step: StepName;
  part?: string;
  ok: boolean;
  result?: unknown;
  dropped?: { item: string; reasons: string[] }[];
  /** Small slips in the answers that code fixed, over every call of the step (t/3382). Absent when none. */
  repairs?: number;
  warnings: string[];
  promptVersion: string;
  calls: CallRecord[];
  error?: StepError;
}

const text = (max: number) => plainText(max);
const list = (max: number, items = 50) => z.array(text(max)).max(items);
const scope = z.looseObject({ in: list(300), out: list(300) });
const subtopicRef = z.looseObject({ id: z.string().min(1), label: text(TOPIC_LIMITS.subtopic), description: text(1000) });
const campRef = z.looseObject({
  key: z.string().regex(CAMP_KEY),
  prefix: z.string().regex(CAMP_PREFIX),
  label: text(TOPIC_LIMITS.campLabel),
  role: z.enum(CAMP_ROLES),
  description: text(TOPIC_LIMITS.campDescription),
  proponents: list(200, 20).default([]),
  /** Real people and organisations, kept apart from `proponents` (kinds of them) so a persona can be checked for names. */
});
export type CampRef = z.infer<typeof campRef>;

export const INPUTS = {
  issue: z.looseObject({ issue: text(TOPIC_LIMITS.issue), scopeIn: list(300).default([]), scopeOut: list(300).default([]) }),
  subtopics: z.looseObject({ issue: text(TOPIC_LIMITS.issue), scope, coreProposition: text(600).optional() }),
  camps: z.looseObject({
    issue: text(TOPIC_LIMITS.issue),
    scope,
    subtopics: z.array(subtopicRef).min(2),
    roles: z.array(z.enum(CAMP_ROLES)).min(2).max(5),
    /** For the `contrast` part: the accepted camps and the two sub-topics to compare. */
    accepted: z.array(campRef).default([]),
    contrastSubtopics: z.array(z.string()).length(2).optional(),
    /** For the `contrast` part: the topic's `namesToAvoid`, so a paragraph can be checked for names (t/3257). Absent is not the same as empty. */
    namesToAvoid: list(200, 100).optional(),
  }),
  seeds: z.looseObject({
    issue: text(TOPIC_LIMITS.issue),
    scope,
    subtopics: z.array(subtopicRef).min(1),
    camps: z.array(campRef).min(2).max(5),
    existing: z.array(z.looseObject({ label: z.string(), category: z.string().optional() })).default([]),
  }),
  personas: z.looseObject({
    issue: text(TOPIC_LIMITS.issue),
    domainPhrase: text(TOPIC_LIMITS.domainPhrase),
    camps: z.array(campRef).min(2).max(5),
    nodes: z.array(z.looseObject({ label: z.string(), category: z.string(), description: z.string() })).default([]),
    /** Real names no persona may contain, one list for the whole topic (t/3176#11). Absent is not the same as empty. */
    namesToAvoid: list(200, 100).optional(),
    /** Authors of the key texts a person typed into the camp profiles. */
    keyTextAuthors: list(200, 100).default([]),
  }),
} as const;

export type StepInput<S extends StepName> = z.infer<(typeof INPUTS)[S]>;

/** One paid model call. The CLI supplies the real one; tests supply a stub. */
export type ModelCall = (prompt: string, maxOutputTokens: number) => Promise<{ text: string; model: string; inputTokens: number; outputTokens: number }>;
