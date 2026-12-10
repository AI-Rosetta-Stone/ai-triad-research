// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { DebateSession } from '../../../types/debate';
import type { UtilitySnapshot } from './types';
import { UTILITY_WEIGHTS } from './types';

type ArgumentNetwork = NonNullable<DebateSession['argument_network']>;

/**
 * Per-turn agent utility curves. Moved verbatim out of useDiagnosticsState (t/1810) so the
 * window and the registry's workspace host compute the Agent Utility section the same way.
 */
export function computePerTurnUtilities(debate: DebateSession | null | undefined, an: ArgumentNetwork | undefined): UtilitySnapshot[] {
  if (!an || an.nodes.length === 0 || !debate) return [];
  const turnNumbers = [...new Set(an.nodes.map(n => n.turn_number))].sort((a, b) => a - b);
  const speakers = [...new Set(an.nodes.filter(n => n.speaker !== 'system' && n.speaker !== 'document').map(n => n.speaker))];
  const cruxes = debate.crux_tracker ?? [];

  return turnNumbers.map(turn => {
    const nodesUpTo = an.nodes.filter(n => n.turn_number <= turn);
    const turnNode = an.nodes.find(n => n.turn_number === turn);

    const byAgent: Record<string, { position_strength: number; attack_effectiveness: number; crux_engagement: number; composite: number }> = {};
    for (const speaker of speakers) {
      const w = UTILITY_WEIGHTS[speaker] ?? { position: 0.33, attack: 0.34, crux: 0.33 };
      const agentNodes = nodesUpTo.filter(n => n.speaker === speaker);
      const undefeated = agentNodes.filter(n => (n.computed_strength ?? n.base_strength ?? 0.5) >= 0.3);
      const position_strength = undefeated.length > 0
        ? undefeated.reduce((s, n) => s + (n.computed_strength ?? n.base_strength ?? 0.5), 0) / undefeated.length : 0;
      const opponentNodes = nodesUpTo.filter(n => n.speaker !== speaker && n.speaker !== 'system' && n.speaker !== 'document');
      const attack_effectiveness = opponentNodes.length > 0
        ? opponentNodes.filter(n => (n.computed_strength ?? n.base_strength ?? 0.5) < 0.3).length / opponentNodes.length : 0;
      let crux_engagement = 0;
      if (cruxes.length > 0) {
        const addressed = cruxes.filter(c =>
          c.speakers_involved.includes(speaker) ||
          c.attacking_claim_ids.some((id: string) => nodesUpTo.some(n => n.id === id && n.speaker === speaker)),
        ).length;
        crux_engagement = addressed / cruxes.length;
      }
      const composite = w.position * position_strength + w.attack * attack_effectiveness + w.crux * crux_engagement;
      byAgent[speaker] = { position_strength, attack_effectiveness, crux_engagement, composite };
    }
    return { turn, entryId: turnNode?.source_entry_id ?? '', speaker: turnNode?.speaker ?? '', byAgent };
  });
}
