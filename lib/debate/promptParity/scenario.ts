// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The fixed AI inputs every parity case renders with (t/1952). These values are part of the proof: changing one changes every snapshot that uses it,
 * so they change only on purpose, together with the snapshots. Nothing here is read from the data repository, the clock or the environment.
 */

import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';
import { POVER_INFO } from '../types.js';
import type { BdiInterpretation } from '../taxonomyTypes.js';
import type { OpeningStagePromptInput, StagePromptInput, SituationDebateInput, SituationTopicSynthesisInput } from '../prompts.js';
import { setPromptCompact } from '../prompts/state.js';
import { setTopicScope } from '../prompts/state.js';

export const CAMPS = ['accelerationist', 'safetyist', 'skeptic'] as const;
export type Camp = typeof CAMPS[number];

/** The debater name each camp is given in the fixtures. */
export const LABELS: Record<Camp, string> = { accelerationist: 'Prometheus', safetyist: 'Sentinel', skeptic: 'Cassandra' };
export const PERSONALITIES: Record<Camp, string> = { accelerationist: 'Bold optimist', safetyist: 'Careful guardian', skeptic: 'Dry empiricist' };
/** Who each camp addresses in the fixtures: the next camp in the ring. */
export const ADDRESSED: Record<Camp, string> = { accelerationist: 'Sentinel', safetyist: 'Cassandra', skeptic: 'Prometheus' };

export const TOPIC = 'Should AI be regulated at the federal level?';
export const PACK_DOMAIN = 'tidal-energy policy and coastal resilience';
export const BACKGROUND = 'A federal bill would require licences for models above a compute threshold.';
export const TAXONOMY_CONTEXT = `## EMPIRICAL GROUNDING\n★ [acc-beliefs-001] Rapid Innovation\n## NORMATIVE COMMITMENTS\n[acc-desires-001] Open Development\n## REASONING APPROACH\n[acc-intentions-001] Market-Led Governance`;
export const TRANSCRIPT = 'Prometheus: AI will drive growth.\nSentinel: Safety must come first.\nCassandra: Both sides oversimplify.';
export const FOCUS_POINT = 'Address the innovation vs. safety tradeoff.';
export const STATEMENT = 'Licensing frontier models would slow open research without reducing the risks regulators name.';
export const SOURCE_CONTENT = 'The bill would require a federal licence to train or deploy any model trained with more than 10^26 operations.';
export const ACTIVE_POVERS = ['Prometheus', 'Sentinel', 'Cassandra'];

export const soulOf = (camp: Camp) => POVER_INFO[camp];
/** The souls of the other two camps, as the stage prompts take them. */
export const opponentSoulsOf = (camp: Camp) => Object.fromEntries(CAMPS.filter(c => c !== camp).map(c => [c, POVER_INFO[c]]));

/**
 * The opponents' souls as a topic pack would supply them (phase 3, t/1945): the same two opponents, but with persona text that differs from the built-in one.
 * A prompt rendered with these changes when the set of opponents is wrong, which the built-in souls cannot show (otherDebaters falls back to the built-in
 * soul of every other camp, so a filter that picked the wrong camps would print the same lines). t/2026.
 */
export const packSoulsOf = (camp: Camp) => Object.fromEntries(CAMPS.filter(c => c !== camp).map(c => {
  const soul = POVER_INFO[c];
  return [c, { ...soul, label: `${soul.label} (pack persona)`, voice: { ...soul.voice, disposition: `Pack-supplied disposition for the ${c} opponent — ${soul.voice.disposition}` } }];
}));

export function stageInput(camp: Camp, overrides: Partial<StagePromptInput> = {}): StagePromptInput {
  return {
    label: LABELS[camp],
    pov: camp,
    soul: soulOf(camp),
    camps: BUILTIN_AI_CONTEXT,
    personality: PERSONALITIES[camp],
    topic: TOPIC,
    taxonomyContext: TAXONOMY_CONTEXT,
    recentTranscript: TRANSCRIPT,
    focusPoint: FOCUS_POINT,
    addressing: ADDRESSED[camp],
    ...overrides,
  };
}

export function openingInput(camp: Camp, overrides: Partial<OpeningStagePromptInput> = {}): OpeningStagePromptInput {
  return {
    label: LABELS[camp],
    pov: camp,
    soul: soulOf(camp),
    camps: BUILTIN_AI_CONTEXT,
    personality: PERSONALITIES[camp],
    topic: TOPIC,
    taxonomyContext: TAXONOMY_CONTEXT,
    priorStatements: '',
    isFirst: true,
    ...overrides,
  };
}

export const situationInput = (): SituationDebateInput => ({
  id: 'sit-201',
  label: 'AI Labor Displacement',
  description: 'AI systems replacing human jobs at scale.',
  interpretations: {
    accelerationist: 'Creative destruction drives new markets.',
    safetyist: 'Workers need protection during transition.',
    skeptic: 'Displacement estimates are overblown.',
  },
});

export const BDI: Record<Camp, BdiInterpretation> = {
  accelerationist: {
    belief: 'AI displaces routine tasks, not overall employment.',
    desire: 'Accelerate productivity gains across all sectors.',
    intention: 'Resist retraining mandates that slow adoption.',
    summary: 'Displacement is limited, so retraining mandates would only slow adoption.',
  },
  safetyist: {
    belief: 'Structural unemployment risk is empirically underestimated.',
    desire: 'Guarantee income security during economic transitions.',
    intention: 'Enact federal retraining and safety-net programs.',
    summary: 'Displacement risk is underestimated, so federal retraining and income support are needed.',
  },
  skeptic: {
    belief: 'Historical automation panics overstate displacement rates.',
    desire: 'Preserve market flexibility without pre-emptive intervention.',
    intention: 'Await evidence before committing to expensive policy.',
    summary: 'Past automation panics overstated displacement, so wait for evidence before costly policy.',
  },
};

export const situationSynthesisInput = (): SituationTopicSynthesisInput => ({
  label: 'AI Labor Displacement',
  description: 'AI systems replacing human jobs at scale.',
  interpretations: BDI,
});

/** Module state the prompt builders read (compact mode, the topic scope). Every case starts from the default, whatever ran before it. */
export function resetPromptState(): void {
  setPromptCompact(false);
  setTopicScope(null);
}
