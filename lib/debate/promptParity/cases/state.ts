// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for prompts/state.ts (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import type { TopicScope } from '../../types.js';
import { formatDebateScopeBlock, formatScopeReminder, hasMeaningfulScope, isCompactModel, setTopicScope } from '../../prompts/state.js';

/** A fixed topic scope for the federal-regulation topic; other case files import it. */
export const SCOPE: TopicScope = {
  core_proposition: 'Whether the federal government should license the training and deployment of frontier AI models',
  relevant_disciplines: ['administrative law', 'computer science', 'economics'],
  on_scope_evidence: ['compute-threshold licensing proposals', 'existing federal licensing regimes'],
  key_tensions: ['open research versus precaution', 'federal versus state authority'],
  off_scope_topics: ['machine consciousness', 'civilizational collapse'],
  drift_signatures: ['sentient machines', 'end of humanity'],
  example_ceiling: 'Economy-wide disruption of one industry sector, not civilizational scale',
  risk_level: 'medium',
  domain: 'US federal technology regulation',
  product_type: 'frontier models',
  time_horizon: 'the next five years',
  excluded_scenarios: ['autonomous weapons', 'machine uprising'],
  explicit_qualifiers: ['federal level only'],
  constraint_confidence: 'explicit',
};

/** The scope with no off-scope topics: hasMeaningfulScope is false for it. */
export const EMPTY_SCOPE: TopicScope = { ...SCOPE, off_scope_topics: [], excluded_scenarios: [], relevant_disciplines: [], example_ceiling: '' };

/** Runs `fn` with the shared topic scope set, and clears it afterwards. */
export function withScope<T>(scope: TopicScope | null, fn: () => T): T {
  setTopicScope(scope);
  try { return fn(); } finally { setTopicScope(null); }
}

export const cases: CaseMap = {
  'state.formatDebateScopeBlock': () => formatDebateScopeBlock(SCOPE),
  'state.formatDebateScopeBlock@minimal': () => formatDebateScopeBlock(EMPTY_SCOPE),
  'state.formatScopeReminder': () => formatScopeReminder(SCOPE),
  'state.isCompactModel@flash-lite': () => isCompactModel('gemini-3.5-flash-lite'),
  'state.isCompactModel@gemma': () => isCompactModel('gemma-4-e4b'),
  'state.isCompactModel@llama': () => isCompactModel('llama-3.3-70b'),
  'state.isCompactModel@claude': () => isCompactModel('claude-sonnet-4-6'),
  'state.hasMeaningfulScope@full': () => hasMeaningfulScope(SCOPE),
  'state.hasMeaningfulScope@no-off-scope': () => hasMeaningfulScope(EMPTY_SCOPE),
  'state.hasMeaningfulScope@null': () => hasMeaningfulScope(null),
};

export const excluded: Record<string, string> = {
  setPromptCompact: 'module-state setter, renders nothing',
  getPromptCompact: 'module-state getter; its effect is pinned by the shared-helpers and turn cases that read it',
  setTopicScope: 'module-state setter, renders nothing',
  getTopicScope: 'module-state getter; its effect is pinned by the shared-helpers cases that set a scope',
};
