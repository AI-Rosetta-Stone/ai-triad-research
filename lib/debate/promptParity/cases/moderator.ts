// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for prompts/moderator.ts (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import type { DebateAudience, DebatePhase, InterventionMove } from '../../types.js';
import { MOVE_TO_FAMILY } from '../../types.js';
import {
  decomposeResolutionPrompt, differenceCheckFocus, microFixAbstractClaims, microFixDirectiveCompliance, microFixInterventionResponse, moderatorInterventionPrompt,
  moderatorSelectionPrompt, newsReportPrompt,
} from '../../prompts/moderator.js';
import { ACTIVE_POVERS, SOURCE_CONTENT, STATEMENT, TOPIC, TRANSCRIPT } from '../scenario.js';
import { SCOPE, withScope } from './state.js';

const AUDIENCES: DebateAudience[] = ['policymakers', 'technical_researchers', 'industry_leaders', 'academic_community', 'general_public'];
const PHASES: DebatePhase[] = ['confrontation', 'argumentation', 'concluding'];
const MOVES = Object.keys(MOVE_TO_FAMILY) as InterventionMove[];

const EDGE_CONTEXT = 'Sentinel attacks Prometheus on the claim that licensing slows open research (edge e3, strength 0.62).';
const TRIGGERS = 'Trigger: two consecutive turns repeat the safety-versus-innovation framing without new evidence.';
const METAPHOR = { source: 'aviation', prompt: 'Treat frontier models like new aircraft types: who certifies them, and when?', reveals: 'Pre-deployment certification can coexist with fast iteration.', challenges: 'The claim that any licence blocks open research.' };
const SOURCE_SUMMARY = 'The bill would require a federal licence to train or deploy any model trained with more than 10^26 operations.';
const ANCHOR = '=== TOPIC ANCHOR ===\nKeep every turn on federal licensing of frontier models.';
const RESOLUTION = 'Congress should require a federal licence for any AI model trained above a fixed compute threshold.';
const CLAUSES = ['Congress should require a licence', 'the licence applies above a fixed compute threshold'];
const FLAGGED = [{ claim: 'Licensing always slows research', index: 0 }, { claim: 'Open models are never misused', index: 2 }];

const interventionArgs = (move: InterventionMove) => [
  move, MOVE_TO_FAMILY[move], 'Sentinel', 'The last two turns restate positions without new evidence.', 'Licensing frontier models would stop open research.', TRANSCRIPT,
] as const;

export const cases: CaseMap = {
  'moderator.moderatorSelectionPrompt@minimal': () => moderatorSelectionPrompt(BUILTIN_AI_CONTEXT, TRANSCRIPT, ACTIVE_POVERS, EDGE_CONTEXT, TRIGGERS),
  ...Object.fromEntries(PHASES.map(p => [`moderator.moderatorSelectionPrompt@${p}`, () => moderatorSelectionPrompt(BUILTIN_AI_CONTEXT, TRANSCRIPT, ACTIVE_POVERS, EDGE_CONTEXT, TRIGGERS, undefined, undefined, p, 'policymakers')])),
  ...Object.fromEntries(AUDIENCES.map(a => [`moderator.moderatorSelectionPrompt@argumentation-${a}`, () => moderatorSelectionPrompt(BUILTIN_AI_CONTEXT, TRANSCRIPT, ACTIVE_POVERS, EDGE_CONTEXT, TRIGGERS, undefined, undefined, 'argumentation', a)])),
  'moderator.moderatorSelectionPrompt@scheme-metaphor-source': () => moderatorSelectionPrompt(BUILTIN_AI_CONTEXT, TRANSCRIPT, ACTIVE_POVERS, EDGE_CONTEXT, TRIGGERS, 'argument_from_expert_opinion', METAPHOR, 'argumentation', 'policymakers', SOURCE_SUMMARY, ANCHOR),
  'moderator.moderatorSelectionPrompt@talmudic': () => moderatorSelectionPrompt(BUILTIN_AI_CONTEXT, TRANSCRIPT, ACTIVE_POVERS, EDGE_CONTEXT, TRIGGERS, undefined, undefined, 'argumentation', 'policymakers', undefined, undefined, 'talmudic'),
  'moderator.moderatorSelectionPrompt@socratic': () => moderatorSelectionPrompt(BUILTIN_AI_CONTEXT, TRANSCRIPT, ['Cassandra'], EDGE_CONTEXT, TRIGGERS, undefined, undefined, 'argumentation', 'policymakers', undefined, undefined, 'socratic'),
  'moderator.moderatorSelectionPrompt@scoped': () => withScope(SCOPE, () => moderatorSelectionPrompt(BUILTIN_AI_CONTEXT, TRANSCRIPT, ACTIVE_POVERS, EDGE_CONTEXT, TRIGGERS, undefined, undefined, 'argumentation', 'policymakers')),
  'moderator.differenceCheckFocus': () => differenceCheckFocus(),
  'moderator.decomposeResolutionPrompt':() => decomposeResolutionPrompt(RESOLUTION),
  ...Object.fromEntries(MOVES.map(m => [`moderator.moderatorInterventionPrompt@${m}`, () => moderatorInterventionPrompt(...interventionArgs(m))])),
  ...Object.fromEntries(AUDIENCES.map(a => [`moderator.moderatorInterventionPrompt@CHALLENGE-${a}`, () => moderatorInterventionPrompt(...interventionArgs('CHALLENGE'), a)])),
  'moderator.moderatorInterventionPrompt@PIN-no-claim': () => moderatorInterventionPrompt('PIN', 'elicitation', 'Cassandra', 'No claim was named.', undefined, TRANSCRIPT, 'policymakers'),
  'moderator.moderatorInterventionPrompt@PIN-source-resolution': () => moderatorInterventionPrompt(...interventionArgs('PIN'), 'policymakers', SOURCE_SUMMARY, RESOLUTION, CLAUSES),
  'moderator.moderatorInterventionPrompt@COMMIT-prior': () => moderatorInterventionPrompt(...interventionArgs('COMMIT'), 'policymakers', SOURCE_SUMMARY, RESOLUTION, CLAUSES, ['Sentinel committed to a licence above the threshold.'], 'Licensing is a toll on open research, not a safeguard.'),
  'moderator.microFixAbstractClaims': () => microFixAbstractClaims(STATEMENT, FLAGGED, '[1] Federal review of 40 licence applications took 14 months (GAO, 2024).', '[1] GAO, 2024; [2] CRS, 2023; [3] NIST, 2024'),
  'moderator.microFixInterventionResponse': () => microFixInterventionResponse(STATEMENT, 'PIN', 'pin_response', '{"pin_response": "string"}', 'Answer the pinned question about the licence threshold before anything else.'),
  'moderator.microFixDirectiveCompliance': () => microFixDirectiveCompliance(STATEMENT, 'PIN', 'Answer the pinned question about the licence threshold.', 'Directly answer: where should the threshold sit?'),
  'moderator.newsReportPrompt@minimal': () => newsReportPrompt(BUILTIN_AI_CONTEXT, TOPIC, '{"areas_of_agreement":[],"areas_of_disagreement":[]}', 'C1 supports C2; C3 attacks C1.', 'Prometheus: AI will drive growth.'),
  'moderator.newsReportPrompt@document-policy': () => newsReportPrompt(BUILTIN_AI_CONTEXT, TOPIC, '{"areas_of_agreement":[],"areas_of_disagreement":[]}', 'C1 supports C2; C3 attacks C1.', 'Prometheus: AI will drive growth.', SOURCE_CONTENT, 'pol-001: federal licensing of frontier models', 'policymakers'),
  ...Object.fromEntries(AUDIENCES.map(a => [`moderator.newsReportPrompt@${a}`, () => newsReportPrompt(BUILTIN_AI_CONTEXT, TOPIC, '{"areas_of_agreement":[]}', 'C1 supports C2.', 'Sentinel: Safety must come first.', undefined, undefined, a)])),
};

export const excluded: Record<string, string> = {};
