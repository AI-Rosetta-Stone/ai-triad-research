// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for prompts/shared-helpers.ts (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import type { DebateAudience, DebatePhase } from '../../types.js';
import {
  buildRecapSection, extractSpeakerVocabulary, formatDoctrinalBoundaries, formatEpistemicStance, formatValueHierarchy, formatVocabularyExclusion, getCharacterBlock, getDetailInstruction,
  getModeratorBias, getPolicymakerFraming, getReadingLevel, getStyleReinforcement, getSynthesisReadingLevel, gradeTargetFor, gradeTargetPreamble, otherDebaters, domainPhraseOf,
} from '../../prompts/shared-helpers.js';
import { setPromptCompact } from '../../prompts/state.js';
import { CAMPS, LABELS, TAXONOMY_CONTEXT, opponentSoulsOf, packSoulsOf, soulOf } from '../scenario.js';
import { SCOPE, withScope } from './state.js';

const AUDIENCES: DebateAudience[] = ['policymakers', 'technical_researchers', 'industry_leaders', 'academic_community', 'general_public'];
const PHASES: DebatePhase[] = ['confrontation', 'argumentation', 'concluding'];

/** Statements in which the same terms recur across two other speakers, so the vocabulary extractor has something to find. */
const ENTRIES = [
  { type: 'statement', speaker: 'safetyist', content: 'Compute thresholds and licensing regimes would give regulators leverage over frontier developers.' },
  { type: 'statement', speaker: 'skeptic', content: 'Licensing regimes rarely track real capability; compute thresholds age badly.' },
  { type: 'statement', speaker: 'safetyist', content: 'The licensing regimes need audits before deployment.' },
  { type: 'statement', speaker: 'accelerationist', content: 'Open development beats permission slips.' },
  { type: 'system', speaker: 'skeptic', content: 'Licensing regimes licensing regimes.' },
];

const perCamp = <T>(name: string, fn: (camp: typeof CAMPS[number]) => T, suffix = ''): CaseMap =>
  Object.fromEntries(CAMPS.map(c => [`shared-helpers.${name}@${c}${suffix}`, () => fn(c)]));
const perAudience = (name: string, fn: (a: DebateAudience | undefined) => unknown): CaseMap => ({
  [`shared-helpers.${name}@default`]: () => fn(undefined),
  ...Object.fromEntries(AUDIENCES.map(a => [`shared-helpers.${name}@${a}`, () => fn(a)])),
});

export const cases: CaseMap = {
  'shared-helpers.domainPhraseOf@builtin-fallback': () => domainPhraseOf(),
  'shared-helpers.domainPhraseOf@pack': () => domainPhraseOf('tidal-energy policy and coastal resilience'),
  ...perCamp('getCharacterBlock', c => getCharacterBlock(c, soulOf(c))),
  ...Object.fromEntries(CAMPS.map(c => [`shared-helpers.getCharacterBlock@${c}-compact`, () => { setPromptCompact(true); try { return getCharacterBlock(c, soulOf(c)); } finally { setPromptCompact(false); } }])),
  ...Object.fromEntries(CAMPS.map(c => [`shared-helpers.getCharacterBlock@${c}-scoped`, () => withScope(SCOPE, () => getCharacterBlock(c, soulOf(c)))])),
  'shared-helpers.extractSpeakerVocabulary@accelerationist': () => extractSpeakerVocabulary(ENTRIES, 'accelerationist'),
  'shared-helpers.extractSpeakerVocabulary@none': () => extractSpeakerVocabulary([], 'accelerationist'),
  'shared-helpers.formatVocabularyExclusion@terms': () => formatVocabularyExclusion(extractSpeakerVocabulary(ENTRIES, 'accelerationist')),
  'shared-helpers.formatVocabularyExclusion@empty': () => formatVocabularyExclusion([]),
  ...perCamp('otherDebaters', c => otherDebaters(LABELS[c], BUILTIN_AI_CONTEXT)),
  ...perCamp('otherDebaters', c => otherDebaters(LABELS[c], BUILTIN_AI_CONTEXT, opponentSoulsOf(c)), '-with-souls'),
  ...perCamp('otherDebaters', c => otherDebaters(LABELS[c], BUILTIN_AI_CONTEXT, packSoulsOf(c) as never), '-pack-souls'), // t/2026: the opponents' persona text comes from the souls passed in
  'shared-helpers.formatEpistemicStance': () => formatEpistemicStance(['Treat absence of proof as open']),
  'shared-helpers.formatValueHierarchy': () => formatValueHierarchy(['Safety before speed', 'Access matters']),
  ...perCamp('formatDoctrinalBoundaries', c => formatDoctrinalBoundaries(c, soulOf(c))),
  ...perAudience('gradeTargetPreamble', a => gradeTargetPreamble(a)),
  ...perAudience('getReadingLevel', a => getReadingLevel(a)),
  ...perAudience('getSynthesisReadingLevel', a => getSynthesisReadingLevel(a)), // t/2193: one grade below the statement target
  ...perAudience('gradeTargetFor', a => gradeTargetFor(a)),
  ...perAudience('getDetailInstruction', a => getDetailInstruction(a)),
  ...perAudience('getStyleReinforcement', a => getStyleReinforcement(a)),
  ...perAudience('getModeratorBias', a => getModeratorBias(a)),
  ...perAudience('getPolicymakerFraming', a => getPolicymakerFraming(a)),
  ...Object.fromEntries(CAMPS.flatMap(c => PHASES.map(p => [`shared-helpers.buildRecapSection@${c}-${p}`, () => buildRecapSection(TAXONOMY_CONTEXT, p, c, soulOf(c))] as const))),
  ...perCamp('buildRecapSection', c => buildRecapSection(TAXONOMY_CONTEXT, undefined, c, soulOf(c)), '-no-phase'),
  'shared-helpers.buildRecapSection@pending-field': () => buildRecapSection(TAXONOMY_CONTEXT, 'argumentation', 'safetyist', soulOf('safetyist'), 'responding_to_intervention'),
  'shared-helpers.buildRecapSection@empty': () => buildRecapSection('', undefined, undefined, soulOf('skeptic')),
};

export const excluded: Record<string, string> = {
  joinList: 'Joins a list inside other prompts; not a prompt itself.',
  campCountWord: 'Spells the camp count inside other prompts; not a prompt itself.',
  allCampsPhrase: 'Writes both or all N inside other prompts; not a prompt itself.',
  campLabel: 'Picks one camp label for an example inside other prompts; not a prompt itself.',
  campKey: 'Picks one camp key for an example inside other prompts; not a prompt itself.',
  exampleNodeId: 'Builds one example node id inside other prompts; not a prompt itself.',
};
