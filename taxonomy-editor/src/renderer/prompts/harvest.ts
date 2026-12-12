// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Harvest dialog AI prompts (t/1587, t/1576): moved verbatim out of HarvestDialog.tsx.

import type { HarvestConflictItem, HarvestSteelmanItem, HarvestConceptItem } from '../utils/harvestUtils';

/** Ask for a label and description of one conflict entry. */
export function buildConflictDescriptionPrompt(item: HarvestConflictItem): string {
  const positionsText = item.positions.map(p => `${p.pover}: ${p.stance}`).join('\n');
  return `Generate a label and description for this conflict entry.

Disagreement: "${item.point}"
${item.bdiLayer ? `BDI layer: ${item.bdiLayer}` : ''}
Positions:
${positionsText}

Return ONLY JSON (no markdown):
{
  "claim_label": "5-10 word label for this conflict",
  "description": "1-2 sentence description of what is contested"
}

IMPORTANT: Return ONLY claim_label and description. Do NOT include linked_taxonomy_nodes or any node IDs.`;
}

/** Ask for a 1-2 sentence condensation of one counterargument. */
export function buildSteelmanCondensationPrompt(item: HarvestSteelmanItem): string {
  return `Condense this counterargument into 1-2 sentences (50-200 chars) that capture the strongest version of the attack from the ${item.attackerPov} perspective. Be specific to the target position, not generic.

Target node: "${item.targetNodeLabel}"
Original argument by ${item.attackerPov}:
"${item.sourceExcerpt}"

Return ONLY the condensed steelman text, no JSON, no quotes.`;
}

/** Ask for a taxonomy-node proposal for one concept. */
export function buildConceptProposalPrompt(item: HarvestConceptItem): string {
  return `Propose a taxonomy node for this concept from an AI policy debate.

Concept: "${item.text}"
Speaker POV: ${item.suggestedPov}

Generate:
1. A 3-8 word plain-language label (newspaper headline style)
2. A genus-differentia description (choose ONE category). IMPORTANT: Encompasses and Excludes MUST each start on a new line (use \\n): "${item.suggestedPov === 'situations' ? 'A situation that [differentia].\\nEncompasses: ...\\nExcludes: ...' : `A Belief / A Desire / An Intention within ${item.suggestedPov} discourse that [differentia].\\nEncompasses: ...\\nExcludes: ...`}"
3. The best category: Desires, Beliefs, or Intentions
4. The node scope: "claim" (specific testable assertion), "scheme" (argumentative pattern), or "bridging" (connects claims to schemes)

Return ONLY JSON (no markdown):
{"label": "...", "description": "...", "category": "Desires or Beliefs or Intentions", "node_scope": "claim or scheme or bridging"}`;
}
