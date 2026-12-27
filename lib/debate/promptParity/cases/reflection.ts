// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for prompts/reflection.ts (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import type { DebateAudience } from '../../types.js';
import { consensusSituationPrompt, crossCuttingNodePrompt, dolceComplianceRetryPrompt, midDebateGapPrompt, reflectionPrompt } from '../../prompts/reflection.js';
import type { ReflectionTaxonomyNode } from '../../prompts/reflection.js';
import { CAMPS, LABELS, PERSONALITIES, TOPIC, TRANSCRIPT, soulOf } from '../scenario.js';

const AUDIENCES: DebateAudience[] = ['policymakers', 'technical_researchers', 'industry_leaders', 'academic_community', 'general_public'];

const NODES: ReflectionTaxonomyNode[] = [
  { id: 'acc-beliefs-001', category: 'Beliefs', label: 'Rapid Innovation', description: 'AI progress compounds when development stays open.', confidence: 0.82, doctrinally_anchored: true },
  { id: 'acc-beliefs-002', category: 'Beliefs', label: 'Capability Plateau Unlikely', description: 'Scaling keeps paying off.', confidence: 0.35 },
  { id: 'acc-desires-001', category: 'Desires', label: 'Open Development', description: 'Keep models and research open.', priority: 5 },
  { id: 'acc-intentions-001', category: 'Intentions', label: 'Market-Led Governance', description: 'Rely on liability and standards, not licences.' },
];
const TAGGED_NODES: ReflectionTaxonomyNode[] = NODES.map((n, i) => ({ ...n, pov_tags: i === 0 ? ['critical'] : i === 1 ? [] : ['critical', 'institutional'] }));
const ENGAGED_NODES: ReflectionTaxonomyNode[] = [
  { ...NODES[0], engagement: { citations: 3, injected: true, claimIds: ['C1', 'C4'], attackedClaimIds: ['C4'], strongestAttack: 0.71 } } as ReflectionTaxonomyNode,
  { ...NODES[2], engagement: { citations: 0, injected: false, claimIds: [], attackedClaimIds: [], strongestAttack: 0 } } as ReflectionTaxonomyNode,
];
const HISTORY_NODES: ReflectionTaxonomyNode[] = [
  { ...NODES[0], record: { used: 25, challenged: 16 }, earlier_wordings: [{ date: '2026-12-11', debate_title: 'Political ads', description: 'AI progress compounds.' }, { date: '2026-07-01', description: 'Progress is good.' }] },
  NODES[1],
];
const UNENGAGED: ReflectionTaxonomyNode[] = [{ id: 'acc-beliefs-009', category: 'Beliefs', label: 'Hardware Overhang', description: 'Idle capacity accelerates sudden jumps.', confidence: 0.4 }];
const ARGS = 'C1: Licensing slows open research.\nC2: Licensing gives regulators leverage.\nC3 attacks C1: A fast licence path would not slow research.';
const COMMITMENTS = 'Prometheus conceded that a fast licence path would not slow research.';
const CONVERGENCE = 'Both sides accept independent audits before deployment.';
const PRIOR = [{ pov: 'safetyist', edits: [{ edit_type: 'revise', proposed_label: 'Audited Deployment', category: 'Intentions' }] }];
const TAG_LABELS = new Map([['critical', 'Critical'], ['institutional', 'Institutional']]);
const PROPOSALS = [
  { pov: 'accelerationist', proposed_label: 'Fast Licence Path', proposed_description: 'A licence that clears in 30 days.', rationale: 'Speed answers the research-slowdown worry.', evidence_entries: ['e3', 'e5'] },
  { pov: 'safetyist', proposed_label: 'Audited Fast Path', proposed_description: 'A fast licence path backed by an audit.', rationale: 'Audit keeps the safeguard.', evidence_entries: ['e4'] },
];

const reflect = (camp: typeof CAMPS[number], extra: unknown[] = []) => (reflectionPrompt as (...a: unknown[]) => string)(
  BUILTIN_AI_CONTEXT, LABELS[camp], camp, PERSONALITIES[camp], TOPIC, NODES, TRANSCRIPT, ...extra);

export const cases: CaseMap = {
  'reflection.midDebateGapPrompt@plain': () => midDebateGapPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT, 'Accelerationist: 12 nodes. Safetyist: 11 nodes. Skeptic: 10 nodes.', ['Licensing slows open research.', 'Compute thresholds age badly.']),
  'reflection.midDebateGapPrompt@focus': () => midDebateGapPrompt(BUILTIN_AI_CONTEXT, TOPIC, TRANSCRIPT, 'Accelerationist: 12 nodes.', ['Licensing slows open research.'], [{ id: 'saf-beliefs-004', label: 'Deployment Audits', description: 'Audits before release catch failure modes. Excludes: post-hoc review.' }]),
  'reflection.crossCuttingNodePrompt': () => crossCuttingNodePrompt(BUILTIN_AI_CONTEXT, [{ point: 'Independent audits help.', povers: ['safetyist', 'skeptic'] }, { point: 'A fast licence path is acceptable.', povers: ['accelerationist', 'safetyist'] }], ['Frontier Licensing', 'Open Weights'], TOPIC),
  ...Object.fromEntries(CAMPS.map(c => [`reflection.reflectionPrompt@${c}`, () => (reflectionPrompt as (...a: unknown[]) => string)(
    BUILTIN_AI_CONTEXT, LABELS[c], c, PERSONALITIES[c], TOPIC, NODES, TRANSCRIPT, undefined, undefined, undefined, undefined, undefined, undefined, soulOf(c))])),
  'reflection.reflectionPrompt@context': () => reflect('accelerationist', [ARGS, COMMITMENTS, CONVERGENCE, 'policymakers', PRIOR, UNENGAGED, soulOf('accelerationist')]),
  'reflection.reflectionPrompt@engagement': () => (reflectionPrompt as (...a: unknown[]) => string)(
    BUILTIN_AI_CONTEXT, LABELS.accelerationist, 'accelerationist', PERSONALITIES.accelerationist, TOPIC, ENGAGED_NODES, TRANSCRIPT, undefined, undefined, undefined, undefined, undefined, undefined, soulOf('accelerationist')),
  'reflection.reflectionPrompt@tagged-seat': () => (reflectionPrompt as (...a: unknown[]) => string)(
    BUILTIN_AI_CONTEXT, LABELS.skeptic, 'skeptic', PERSONALITIES.skeptic, TOPIC, TAGGED_NODES, TRANSCRIPT, undefined, undefined, undefined, undefined, undefined, undefined, soulOf('skeptic'), 'critical', TAG_LABELS),
  'reflection.reflectionPrompt@untagged-seat': () => (reflectionPrompt as (...a: unknown[]) => string)(
    BUILTIN_AI_CONTEXT, LABELS.skeptic, 'skeptic', PERSONALITIES.skeptic, TOPIC, TAGGED_NODES, TRANSCRIPT, undefined, undefined, undefined, undefined, undefined, undefined, soulOf('skeptic'), null, TAG_LABELS),
  'reflection.reflectionPrompt@pack-domain': () => (reflectionPrompt as (...a: unknown[]) => string)(
    BUILTIN_AI_CONTEXT, LABELS.skeptic, 'skeptic', PERSONALITIES.skeptic, TOPIC, NODES, TRANSCRIPT, undefined, undefined, undefined, undefined, undefined, undefined, soulOf('skeptic'), null, undefined, 'tidal-energy policy and coastal resilience'),
  ...Object.fromEntries(AUDIENCES.map(a => [`reflection.reflectionPrompt@accelerationist-${a}`, () => (reflectionPrompt as (...x: unknown[]) => string)(
    BUILTIN_AI_CONTEXT, LABELS.accelerationist, 'accelerationist', PERSONALITIES.accelerationist, TOPIC, NODES, TRANSCRIPT, undefined, undefined, undefined, a, undefined, undefined, soulOf('accelerationist'))])),
  'reflection.reflectionPrompt@scoped': () => (reflectionPrompt as (...a: unknown[]) => string)(
    BUILTIN_AI_CONTEXT, LABELS.accelerationist, 'accelerationist', PERSONALITIES.accelerationist, TOPIC, HISTORY_NODES, TRANSCRIPT, ARGS, undefined, undefined, undefined, undefined, UNENGAGED, soulOf('accelerationist'), undefined, undefined, undefined, 'scoped'),
  'reflection.reflectionPrompt@operations': () => (reflectionPrompt as (...a: unknown[]) => string)(
    BUILTIN_AI_CONTEXT, LABELS.accelerationist, 'accelerationist', PERSONALITIES.accelerationist, TOPIC, HISTORY_NODES, TRANSCRIPT, ARGS, undefined, undefined, undefined, undefined, UNENGAGED, soulOf('accelerationist'), undefined, undefined, undefined, 'operations'),
  'reflection.consensusSituationPrompt': () => consensusSituationPrompt(PROPOSALS, { 'accelerationist|safetyist': 0.74 }, 'debate-0001'),
  'reflection.dolceComplianceRetryPrompt@first': () => dolceComplianceRetryPrompt(BUILTIN_AI_CONTEXT, 
    { edit_type: 'revise', node_id: 'acc-beliefs-001', category: 'Beliefs', proposed_label: 'Rapid Innovation', proposed_description: 'Progress compounds under open development.', rationale: 'The debate showed it.', confidence: 'high', evidence_entries: ['e3'] },
    [{ rule: 'no-self-reference', severity: 'error', message: 'The description refers to the debate.' }], 1),
  'reflection.dolceComplianceRetryPrompt@second-no-optional': () => dolceComplianceRetryPrompt(BUILTIN_AI_CONTEXT, 
    { edit_type: 'add', node_id: null, category: 'Desires', proposed_label: 'Fast Licence Path', proposed_description: 'A licence that clears in 30 days.', rationale: 'Speed answers the slowdown worry.' },
    [{ rule: 'label-length', severity: 'warn', message: 'The label is too long.' }, { rule: 'no-self-reference', severity: 'error', message: 'The description refers to the debate.' }], 2),
};

export const excluded: Record<string, string> = {};
