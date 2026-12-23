// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What the three AI generators do with a model reply, as plain functions (t/1587, t/1576):
// parse it, validate it, and say how the item changes; plus the item's fallback when the
// call fails. Moved out of HarvestDialog.tsx; no React, no bridge.

import {
  validateConflictDescription,
  validateCondensedSteelman,
  validateProposedConcept,
} from '../../utils/harvestUtils';
import type { CampSlice } from '@lib/debate/campSlice';
import type { HarvestConflictItem, HarvestSteelmanItem, HarvestConceptItem } from '../../utils/harvestUtils';
import { harvestFallbackDescription, harvestFallbackLabel } from './harvestVerbatimText'; // t/1226

/** Strips markdown fences and cuts the reply to its outermost {...}; a reply with no braces is returned as it is. */
export function jsonTextOf(text: string): string {
  const cleaned = text.replace(/```json\s*/g, '').replace(/```/g, '').trim();
  const fb = cleaned.indexOf('{'), lb = cleaned.lastIndexOf('}');
  return fb >= 0 && lb > fb ? cleaned.slice(fb, lb + 1) : cleaned;
}

/** Conflict item patch from a reply. Throws when the reply is not JSON. Real linked nodes always win over AI ones. */
export function conflictPatchFromReply(
  item: HarvestConflictItem, replyText: string, allNodeIds: Set<string>,
): Partial<HarvestConflictItem> {
  const parsed = JSON.parse(jsonTextOf(replyText));
  const generated = {
    claim_label: parsed.claim_label || harvestFallbackLabel(item),
    description: parsed.description || harvestFallbackDescription(item),
    linked_taxonomy_nodes: item.linkedNodes, // Always use real IDs, not AI-generated
  };
  return {
    generatedLabel: generated.claim_label,
    generatedDescription: generated.description,
    linkedNodes: generated.linked_taxonomy_nodes,
    warnings: validateConflictDescription(generated, allNodeIds),
  };
}

export function conflictFallbackPatch(item: HarvestConflictItem): Partial<HarvestConflictItem> {
  return {
    generatedLabel: harvestFallbackLabel(item),
    generatedDescription: harvestFallbackDescription(item),
    warnings: ['AI generation failed — using fallback text'],
  };
}

/** Steelman item patch from a reply: the text with its surrounding quotes removed, and its warnings. */
export function steelmanPatchFromReply(item: HarvestSteelmanItem, replyText: string, camps: CampSlice): Partial<HarvestSteelmanItem> {
  const condensed = replyText.trim().replace(/^["']|["']$/g, '');
  return {
    proposedSteelman: condensed,
    warnings: validateCondensedSteelman(condensed, item.sourceExcerpt, item.attackerPov, camps),
  };
}

export function steelmanFallbackPatch(item: HarvestSteelmanItem): Partial<HarvestSteelmanItem> {
  return {
    proposedSteelman: item.sourceExcerpt.slice(0, 150),
    warnings: ['AI condensation failed — using truncated original'],
  };
}

/** Concept item patch from a reply. Throws when the reply is not JSON. */
export function conceptPatchFromReply(
  item: HarvestConceptItem, replyText: string, existingLabels: Set<string>, camps: CampSlice,
): Partial<HarvestConceptItem> {
  const parsed = JSON.parse(jsonTextOf(replyText));
  const warnings = validateProposedConcept(
    { label: parsed.label, description: parsed.description, pov: item.suggestedPov, category: parsed.category || item.suggestedCategory },
    existingLabels,
    camps,
  );
  return {
    suggestedLabel: parsed.label || item.text.slice(0, 40),
    suggestedDescription: parsed.description || item.text,
    suggestedCategory: parsed.category || item.suggestedCategory,
    warnings,
  };
}

export function conceptFallbackPatch(item: HarvestConceptItem): Partial<HarvestConceptItem> {
  return {
    suggestedLabel: item.text.slice(0, 40),
    suggestedDescription: item.text,
    warnings: ['AI generation failed'],
  };
}
