// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Types shared by HarvestDialog and its extracted helpers (t/1587, t/1576). Moved from HarvestDialog.tsx unchanged.

import type { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import type { ArgumentNetworkNode } from '../../types/debate';
import type { HarvestConflictItem, HarvestSteelmanItem, HarvestVerdictItem, HarvestConceptItem } from '../../utils/harvestUtils';

export interface TaxonomyProposal {
  id: string;
  label: string;
  description: string;
  pov: string;
  category: string;
  rationale: string;
  sourceClaims: string[];
  checked: boolean;
}

export interface TaxonomyModification {
  id: string;
  nodeId: string;
  nodeLabel: string;
  modificationType: string;
  suggestedChange: string;
  rationale: string;
  sourceClaims: string[];
  checked: boolean;
}

export interface ConcessionUpdate {
  id: string;
  nodeId: string;
  nodeLabel: string;
  nodeDescription: string;
  updateType: 'qualify' | 'weaken' | 'retire';
  bdiLayer: string;
  weightedScore: number;
  distinctDebates: number;
  concessions: {
    text: string;
    speaker: string;
    concededTo: string;
    debateId: string;
    type: 'full' | 'conditional' | 'tactical';
  }[];
  checked: boolean;
}

export type TaxState = ReturnType<typeof useTaxonomyStore.getState>;

/** What the dialog loads for one harvest: the five item lists plus the optional synthesis parse. */
export interface HarvestCandidates {
  conflicts: HarvestConflictItem[];
  steelmans: HarvestSteelmanItem[];
  verdicts: HarvestVerdictItem[];
  concepts: HarvestConceptItem[];
  concessionUpdates: ConcessionUpdate[];
  synthesis: { proposals: TaxonomyProposal[]; modifications: TaxonomyModification[] } | null;
}

export type NodeLabelFn = (id: string) => string | null;
export type AnNodes = ArgumentNetworkNode[];
