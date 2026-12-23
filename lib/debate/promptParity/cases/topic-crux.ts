// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for prompts/topic-crux.ts (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import {
  classifyCounterfactualTypePrompt, classifyOffScopeDrift, coverageCheckPrompt, cruxRefreshPrompt, decontextualizeCruxPrompt, elementDecompositionPrompt,
  entailmentRepairPrompt, extractTopicStructurePrompt, improveDebateTopicPrompt, offScopeRepairHint, topicScopeExtractionPrompt,
} from '../../prompts/topic-crux.js';
import type { OffScopeDriftType } from '../../prompts/topic-crux.js';
import { STATEMENT, TOPIC, TRANSCRIPT } from '../scenario.js';
import { SCOPE } from './state.js';

const DRIFTS: OffScopeDriftType[] = ['evidence', 'severity', 'domain'];
const CLAIM = 'Licensing frontier models would slow open research.';
const CRUXES = [
  { id: 'cx-1', claim_text: 'Licensing slows open research', flipping_argument_text: 'A licence that clears in 30 days would not slow it.' },
  { id: 'cx-2', claim_text: 'Compute thresholds track capability', flipping_argument_text: 'Small models passing the same evals would break the proxy.' },
];
const ELEMENTS = [{ text: 'Congress requires a licence', element_type: 'action' }, { text: 'above a fixed compute threshold', element_type: 'condition' }];

export const cases: CaseMap = {
  'topic-crux.topicScopeExtractionPrompt@plain': () => topicScopeExtractionPrompt(BUILTIN_AI_CONTEXT, TOPIC),
  'topic-crux.topicScopeExtractionPrompt@additions': () => topicScopeExtractionPrompt(BUILTIN_AI_CONTEXT, TOPIC, [{ dimension: 'time horizon', detail: 'the next five years' }, { dimension: 'jurisdiction', detail: 'federal level only' }]),
  'topic-crux.extractTopicStructurePrompt': () => extractTopicStructurePrompt(TOPIC),
  'topic-crux.entailmentRepairPrompt': () => entailmentRepairPrompt(STATEMENT, CLAIM),
  'topic-crux.decontextualizeCruxPrompt': () => decontextualizeCruxPrompt(CLAIM, TOPIC, ['Prometheus', 'Sentinel'], ['Sentinel: Safety must come first.', 'Prometheus: Licences slow open research.']),
  'topic-crux.classifyCounterfactualTypePrompt': () => classifyCounterfactualTypePrompt(CRUXES, TOPIC),
  'topic-crux.cruxRefreshPrompt@concessions': () => cruxRefreshPrompt(
    [{ id: 'cx-1', description: 'Whether licensing slows open research', polarity: 0.3, disagreement_type: 'empirical' }, { id: 'cx-2', description: 'Whether compute thresholds track capability', polarity: -0.2 }],
    [{ speaker: 'Prometheus', conceded_text: 'A fast licence path would not slow research.' }], TRANSCRIPT, TOPIC),
  'topic-crux.cruxRefreshPrompt@none': () => cruxRefreshPrompt([{ id: 'cx-1', description: 'Whether licensing slows open research', polarity: 0 }], [], TRANSCRIPT, TOPIC),
  'topic-crux.classifyOffScopeDrift@domain': () => classifyOffScopeDrift(['The argument turns on machine consciousness.'], SCOPE),
  'topic-crux.classifyOffScopeDrift@severity': () => classifyOffScopeDrift(['The argument claims an existential catastrophe.'], SCOPE),
  'topic-crux.classifyOffScopeDrift@evidence': () => classifyOffScopeDrift(['The example is anecdotal.'], SCOPE),
  ...Object.fromEntries(DRIFTS.map(d => [`topic-crux.offScopeRepairHint@${d}`, () => offScopeRepairHint(d, SCOPE)])),
  'topic-crux.offScopeRepairHint@domain-no-off-scope': () => offScopeRepairHint('domain', { ...SCOPE, off_scope_topics: [] }),
  'topic-crux.elementDecompositionPrompt': () => elementDecompositionPrompt(BUILTIN_AI_CONTEXT, 'Congress should require a federal licence for any AI model trained above a fixed compute threshold.'),
  'topic-crux.coverageCheckPrompt': () => coverageCheckPrompt(ELEMENTS, ['Sentinel argued the licence is a safeguard.', 'Prometheus argued the threshold is arbitrary.']),
  'topic-crux.improveDebateTopicPrompt': () => improveDebateTopicPrompt(BUILTIN_AI_CONTEXT, 'AI regulation'),
};

export const excluded: Record<string, string> = {};
