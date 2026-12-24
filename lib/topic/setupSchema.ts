// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The files a topic holds while it is being set up (t/3148; approved design t/3148#3, #4, #6). The app and the PowerShell
 * commands read and write the same files; the generated JSON Schemas (taxonomy/schemas/*.schema.json) are PowerShell's copy.
 *
 * NEVER SERVED: the hosted site must not serve `setup/**` or `camps/*.profile.json`. They hold drafts, costs and people's names.
 *
 * Every object is loose (unknown fields are kept). Times are UTC ISO strings.
 */

import { z } from 'zod';
import { CAMP_KEY, TOPIC_ID, TOPIC_LIMITS, plainText } from './schema.js';

export const SETUP_FILES = Object.freeze({
  flow: 'setup/flow.json',
  scope: 'setup/scope.json',
  subtopics: 'setup/subtopics.json',
  thresholds: 'setup/thresholds.json',
});
/** A camp's profile. The key follows the manifest's camp key pattern, so it is safe as a file name before topic.json exists. */
export function campProfilePath(key: string): string {
  if (!CAMP_KEY.test(key)) throw new RangeError(`not a camp key: "${key.slice(0, 40)}"`);
  return `camps/${key}.profile.json`;
}

export const STAGE_IDS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
export type StageId = (typeof STAGE_IDS)[number];
export const STAGE_STATES = ['not_started', 'in_progress', 'approved', 'reopened'] as const;
/** How a run that did not finish ended. A good run records nothing. */
export const RUN_OUTCOMES = ['failed', 'cancelled', 'budget'] as const;
/** What a reopened stage can flag. A reader keeps a kind it does not know. */
export const FLAGGED_KINDS = ['node', 'persona', 'interpretation', 'situation', 'subtopics', 'camp'] as const;

const isoTime = z.iso.datetime();
const stageId = z.enum(STAGE_IDS);
const count = z.number().int().min(0);
const usd = z.number().min(0);
const textList = (max: number, items: number) => z.array(plainText(max)).max(items);

const approval = z.looseObject({
  /** A display name, never an email address: the pack is pushed to a repository that may be public. */
  by: plainText(80).regex(/^[^@]*$/, 'a display name, never an email address'),
  at: isoTime,
});

const stage = z.looseObject({
  state: z.enum(STAGE_STATES),
  /** Required when approved; kept as the last approval when reopened. */
  approved: approval.optional(),
  calls: count,
  costUsd: usd,
  /** The stage command's working draft. Its owner publishes the shape; it is versioned apart from this file. */
  draft: z.looseObject({ schemaVersion: z.number().int().min(1) }).optional(),
  draftUpdatedAt: isoTime.optional(),
  /** Why the last run did not finish (t/3148#9). The next good run removes it. */
  lastRun: z.looseObject({ outcome: z.enum(RUN_OUTCOMES), message: plainText(300), at: isoTime }).optional(),
});

/** The values the manifest owns from stage 3 on. Until then they live here and nowhere else. */
const pending = z.looseObject({
  topicId: z.string().regex(TOPIC_ID).optional(),
  name: plainText(TOPIC_LIMITS.name).optional(),
  issue: plainText(TOPIC_LIMITS.issue).optional(),
  domainPhrase: plainText(TOPIC_LIMITS.domainPhrase).optional(),
  /** Stage 3's two answers. They become the manifest's module switches. */
  policyActions: z.boolean().optional(),
  empiricalFactCheck: z.boolean().optional(),
});

const flaggedItem = z.looseObject({
  kind: plainText(40),
  id: plainText(80),
  /** Whose interpretation of a situation is flagged. */
  camp: z.string().regex(CAMP_KEY).optional(),
  /** The stage whose change caused the flag. */
  stage: stageId,
  at: isoTime,
});

const stages = z.looseObject(
  Object.fromEntries(STAGE_IDS.map((id) => [id, stage.optional()])) as Record<StageId, z.ZodOptional<typeof stage>>,
);

export const SetupFlowStructureSchema = z.looseObject({
  schemaVersion: z.literal(1),
  /** +1 on each write. A writer refuses when it changed since the file was read; it merges its own stage and keeps the others. */
  revision: count,
  /** When the person's work on the topic was last saved, including decisions written to other files. */
  updatedAt: isoTime.optional(),
  pending: pending.optional(),
  budgetUsd: usd.optional(),
  /** Real people and organisations no debater voice may use, for the whole topic (t/3225). It never says who holds which view. Missing means never asked; [] means none. */
  namesToAvoid: textList(200, 100).optional(),
  /** A missing stage is not_started. */
  stages,
  /** Items drafted from text that has since changed. A person's decision removes the entry. */
  flagged: z.array(flaggedItem).default([]),
});

export const SetupFlowSchema = SetupFlowStructureSchema.superRefine((flow, ctx) => {
  for (const id of STAGE_IDS) {
    const s = flow.stages[id];
    if (s?.state === 'approved' && !s.approved) ctx.addIssue({ code: 'custom', path: ['stages', id, 'approved'], message: 'an approved stage says who approved it and when' });
  }
});

export const SetupScopeSchema = z.looseObject({
  schemaVersion: z.literal(1),
  in: textList(300, 50),
  out: textList(300, 50),
  coreProposition: plainText(600).optional(),
  tensions: textList(300, 50),
});

const SUBTOPIC_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const subtopic = z.looseObject({
  /** Stable: a rename never changes it. Seeds record it, so a removed sub-topic can be told from a renamed one. */
  id: z.string().regex(SUBTOPIC_ID),
  label: plainText(TOPIC_LIMITS.subtopic), description: plainText(1000),
  tensions: textList(300, 20),
});
export const SetupSubtopicsStructureSchema = z.looseObject({ schemaVersion: z.literal(1), subtopics: z.array(subtopic).max(TOPIC_LIMITS.subtopics) });
export const SetupSubtopicsSchema = SetupSubtopicsStructureSchema.superRefine((file, ctx) => {
  const labels = new Set<string>();
  const ids = new Set<string>();
  file.subtopics.forEach((s, i) => {
    const label = s.label.toLowerCase();
    if (labels.has(label)) ctx.addIssue({ code: 'custom', path: ['subtopics', i, 'label'], message: 'two sub-topics share a label' });
    if (ids.has(s.id)) ctx.addIssue({ code: 'custom', path: ['subtopics', i, 'id'], message: 'two sub-topics share an id' });
    labels.add(label);
    ids.add(s.id);
  });
});

/** A camp's profile: `proponents` are a model's suggestions of kinds of people; `keyTexts` is filled in only by a person. Never counted as sources. The key must equal the file name (the reader checks it). */
export const CampProfileSchema = z.looseObject({
  schemaVersion: z.literal(1),
  key: z.string().regex(CAMP_KEY),
  proponents: textList(200, 20),
  keyTexts: z.array(z.looseObject({
    title: plainText(300),
    author: plainText(200).optional(),
    year: z.number().int().optional(),
    url: z.url({ protocol: /^https?$/ }).optional(),
  })).max(30),
});

/** Named numbers that tune the flow's rules. The commands that use a name add it, with its default, to setup-thresholds.defaults.json. */
export const SetupThresholdsSchema = z.looseObject({ schemaVersion: z.literal(1) }).catchall(z.number());

/**
 * How a node was first drafted: an optional field on a node, written once at creation. Absent means unknown. A later pack format
 * may add values, so a reader treats one it does not know as unknown and keeps it.
 */
export const NODE_ORIGINS = ['seed', 'document', 'debate', 'person'] as const;
export type NodeOrigin = (typeof NODE_ORIGINS)[number];

export type SetupFlow = z.infer<typeof SetupFlowSchema>;
export type SetupStage = NonNullable<SetupFlow['stages']['1']>;
export type SetupScope = z.infer<typeof SetupScopeSchema>;
export type SetupSubtopics = z.infer<typeof SetupSubtopicsSchema>;
export type CampProfile = z.infer<typeof CampProfileSchema>;
