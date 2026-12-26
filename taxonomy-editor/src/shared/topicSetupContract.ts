// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3191: what the new-topic screens and the main process say to each other about the setup commands. The shapes
// follow the command contract (t/3149#9). Types and names only; it is outside main/ and renderer/ so both may import it.
// Two points the contract left open were confirmed by PowerShell (p/373#11).

import type { CampProfile, SetupFlow, SetupScope, SetupSubtopics, StageId } from '../../../lib/topic/setupSchema.js';

export type TopicModelCommand =
  | 'Test-TopicIssue' | 'Find-TopicSubtopic' | 'Find-TopicCamp' | 'New-TopicSeed' | 'New-CampPersona' | 'Test-CampPersona';
export type TopicWriteCommand =
  | 'New-TopicPack' | 'Use-TopicPack' | 'Get-TopicStatus' | 'Set-TopicIssue' | 'Set-TopicSubtopic' | 'Set-TopicCamp'
  | 'Set-CampPersona' | 'Save-TopicDraft' | 'Resolve-TopicFlag' | 'Get-TopicCoverage' | 'Test-TopicPack' | 'Approve-TaxonomyProposal';
export type TopicCommandName = TopicModelCommand | TopicWriteCommand;

export interface TopicCommandRequest {
  /** Chosen by the screen, new for each run: it names the run for progress and cancel. */
  runId: string;
  command: TopicCommandName;
  /** The command's parameters by their PowerShell names, without the dash. Never a key. */
  params: Record<string, unknown>;
}

/** The `##topic` line names its kind in `event`. */
export type TopicProgressEvent =
  | { event: 'start'; command: TopicCommandName; stage: StageId; totalCalls: number }
  | { event: 'call'; n: number; of: number; part: string }
  | { event: 'callDone'; n: number; costUsd: number }
  | { event: 'end'; status: TopicStepStatus };

export interface TopicProgressMessage {
  runId: string;
  progress: TopicProgressEvent;
}

export type TopicStepStatus = 'Completed' | 'Partial' | 'Cancelled' | 'BudgetStop' | 'Failed';

export const TOPIC_ERROR_CODES = [
  'NoKey', 'Offline', 'BadReply', 'InvalidInput', 'ProviderRefused', 'InvalidPack', 'GitRefused', 'Busy', 'Changed', 'MissingTool', 'Internal',
] as const;
export type TopicErrorCode = (typeof TOPIC_ERROR_CODES)[number];

export interface TopicCommandError {
  code: TopicErrorCode;
  goal: string;
  /** A plain sentence, shown to the person as written. */
  problem: string;
  location: string;
  nextSteps: string[];
}

/**
 * How every run ends. A command that fails, or is refused, resolves with status `Failed`; it does not reject.
 * A command that calls no model reports success the same way, with its object in `result` and `calls` 0.
 */
export interface TopicStepResult {
  command: TopicCommandName;
  stage?: StageId;
  status: TopicStepStatus;
  calls: number;
  costUsd: number;
  done: string[];
  remaining: string[];
  result?: unknown;
  error?: TopicCommandError;
  /** The three below come with `BudgetStop`. */
  budgetUsd?: number;
  spentUsd?: number;
  projectedUsd?: number;
}

/** What `-WhatIf` returns for a command that calls a model. Nothing is written and no call is made. */
export interface TopicCallPlan {
  calls: number;
  parts: { part: string; model: string; inputTokens: number; expectedOutputTokens: number; maxOutputTokens: number }[];
  costUsdLow: number;
  costUsdHigh: number;
  budgetUsd: number;
  spentUsd: number;
  withinBudget: boolean;
}

export type TopicPlanOutcome = { ok: true; plan: TopicCallPlan } | { ok: false; failure: TopicStepResult };

/** `setup/flow.json` as read. Only commands write it. */
export type TopicFlowRead =
  | { state: 'ok'; flow: SetupFlow }
  | { state: 'absent' }
  | { state: 'invalid'; problem: string };

/** t/3332: `setup/scope.json` and `setup/subtopics.json` as read, so a finished step can show what was saved. */
export type TopicScopeRead =
  | { state: 'ok'; scope: SetupScope }
  | { state: 'absent' }
  | { state: 'invalid'; problem: string };
export type TopicSubtopicsRead =
  | { state: 'ok'; subtopics: SetupSubtopics }
  | { state: 'absent' }
  | { state: 'invalid'; problem: string };

/** t/3341: an approved topic's camps, from topic.json and each camp's profile file. `absent` until stage 3 writes topic.json. */
export interface TopicSetupCamp {
  key: string; prefix: string; label: string; role: string; description: string;
  /** Only when the manifest declares palette slots. */
  slot?: string;
  /** Empty when the camp has no profile file. */
  proponents: CampProfile['proponents'];
  keyTexts: CampProfile['keyTexts'];
}
export type TopicCampsRead =
  | { state: 'ok'; camps: TopicSetupCamp[]; policyActions: boolean; empiricalFactCheck: boolean }
  | { state: 'absent' }
  | { state: 'invalid'; problem: string };

/** t/3475: one drafted idea, as its file holds it. `index` is its place in the file, which `Approve-TaxonomyProposal` takes. */
export interface TopicSeedProposal {
  index: number;
  /** A camp's key, or `situations`. */
  pov: string; category?: string; suggested_id: string; label: string; description: string; rationale?: string;
  /** Absent or `pending` until a command applies or rejects it. */
  status?: string;
  [field: string]: unknown;
}
export type TopicSeedsRead =
  | { state: 'ok'; files: { file: string; generatedAt?: string; proposals: TopicSeedProposal[] }[] }
  | { state: 'absent' }
  | { state: 'invalid'; problem: string };

/** t/3475: each camp's voice file as written; `persona` is null until the camp has one. */
export type TopicVoicesRead =
  | { state: 'ok'; voices: { camp: string; persona: Record<string, unknown> | null }[] }
  | { state: 'absent' }
  | { state: 'invalid'; problem: string };

/** t/3475: the newest debate `Test-CampPersona` wrote in the topic. */
export type TopicTestDebateRead =
  | { state: 'ok'; file: string; transcript: { speaker: string; type: string; content: string }[] }
  | { state: 'absent' }
  | { state: 'invalid'; problem: string };

/**
 * t/3474: `Approve-TaxonomyProposal`'s params are `File` (a seed file's name, from the seed read) and `Decision`,
 * a list of `{ index, approve, label? }` (`label` only with `approve: true`). This is its result's `result`.
 */
export interface TopicApplyResult {
  applied: number; rejected: number; failed: number; skipped: number; pending: number;
  failures: { index: number; reason: string }[];
}

/** `Get-TopicStatus`'s object, in a result's `result`. */
export interface TopicStatus {
  state: 'InSetup' | 'Ready';
  topicId?: string;
  name?: string;
  issue?: string;
  budgetUsd?: number;
  spentUsd: number;
  stages: {
    stage: StageId; state: 'not_started' | 'in_progress' | 'approved' | 'reopened'; approvedBy?: string; approvedAt?: string;
    calls: number; costUsd: number; lastRun?: { outcome: 'failed' | 'cancelled' | 'budget'; message: string; at: string }; running: boolean;
  }[];
  flagged: { kind: string; id: string; camp?: string; stage: StageId; at: string }[];
  measures: { evidenced: number; citedNotEvidenced: number; noSource: number; nodesNotIndexed: number; indexCurrent: boolean | null; documents: number; awaitingReview: number };
  nextAction?: { command: TopicCommandName; stage: StageId; reason: string };
}
