// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The three AI generators of HarvestDialog (t/1587, t/1576): conflict descriptions, steelman
// condensations and concept proposals. Moved out of HarvestDialog.tsx; each keeps its own
// try/catch with the inline error record, one call per checked item, in order.

import { useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDebateStore } from '../../hooks/useDebateStore';
import { getStoredModel } from '../../hooks/useTaxonomyStore';
import type { CampSlice } from '@lib/debate/campSlice';
import type { HarvestConflictItem, HarvestSteelmanItem, HarvestConceptItem } from '../../utils/harvestUtils';
import {
  buildConceptProposalPrompt, buildConflictDescriptionPrompt, buildSteelmanCondensationPrompt,
} from '../../prompts/harvest';
import {
  conceptFallbackPatch, conceptPatchFromReply, conflictFallbackPatch, conflictPatchFromReply,
  steelmanFallbackPatch, steelmanPatchFromReply,
} from './harvestGeneration';

interface Params {
  conflicts: HarvestConflictItem[];
  steelmans: HarvestSteelmanItem[];
  concepts: HarvestConceptItem[];
  setConflicts: Dispatch<SetStateAction<HarvestConflictItem[]>>;
  setSteelmans: Dispatch<SetStateAction<HarvestSteelmanItem[]>>;
  setConcepts: Dispatch<SetStateAction<HarvestConceptItem[]>>;
  allNodeIds: Set<string>;
  existingLabels: Set<string>;
  /** The topic's camps, for the validators' warnings (t/2778). */
  camps: CampSlice;
}

const currentModel = () => useDebateStore.getState().debateModel || getStoredModel();

/** Replaces the item with the given id by itself plus the patch. */
function patchById<T extends { id: string }>(id: string, patch: Partial<T>) {
  return (prev: T[]) => prev.map(x => x.id === id ? { ...x, ...patch } : x);
}

export function useHarvestGeneration(p: Params) {
  const [generatingConflicts, setGeneratingConflicts] = useState(false);
  const [generatingSteelmans, setGeneratingSteelmans] = useState(false);

  // AI-generate conflict descriptions for checked items
  const generateConflictDescriptions = async () => {
    const checked = p.conflicts.filter(c => c.checked && !c.generatedLabel);
    if (checked.length === 0) return;
    setGeneratingConflicts(true);

    const model = currentModel();

    for (const item of checked) {
      try {
        const { text } = await api.generateText(buildConflictDescriptionPrompt(item), model);
        p.setConflicts(patchById(item.id, conflictPatchFromReply(item, text, p.allNodeIds)));
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'harvest-dialog',
          level: 'error',
          message: 'AI conflict description generation failed',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        p.setConflicts(patchById(item.id, conflictFallbackPatch(item)));
      }
    }
    setGeneratingConflicts(false);
  };

  // AI-condense steelman candidates
  const generateSteelmanCondensations = async () => {
    const checked = p.steelmans.filter(s => s.checked && !s.proposedSteelman);
    if (checked.length === 0) return;
    setGeneratingSteelmans(true);

    const model = currentModel();

    for (const item of checked) {
      try {
        const { text } = await api.generateText(buildSteelmanCondensationPrompt(item), model);
        p.setSteelmans(patchById(item.id, steelmanPatchFromReply(item, text, p.camps)));
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'harvest-dialog',
          level: 'error',
          message: 'AI steelman condensation failed',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        p.setSteelmans(patchById(item.id, steelmanFallbackPatch(item)));
      }
    }
    setGeneratingSteelmans(false);
  };

  // AI-generate concept proposals for checked items
  const generateConceptProposals = async () => {
    const checked = p.concepts.filter(c => c.checked && !c.suggestedLabel);
    if (checked.length === 0) return;

    const model = currentModel();

    for (const item of checked) {
      try {
        const { text } = await api.generateText(buildConceptProposalPrompt(item), model);
        p.setConcepts(patchById(item.id, conceptPatchFromReply(item, text, p.existingLabels, p.camps)));
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'harvest-dialog',
          level: 'error',
          message: 'AI concept proposal generation failed',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        p.setConcepts(patchById(item.id, conceptFallbackPatch(item)));
      }
    }
  };

  const generateAll = () => { void generateConflictDescriptions(); void generateSteelmanCondensations(); void generateConceptProposals(); };

  return { generating: generatingConflicts || generatingSteelmans, generateAll };
}
