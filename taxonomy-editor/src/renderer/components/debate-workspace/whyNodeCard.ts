// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1308 (Design, p/14#295): what the Why view's node popup shows. A pure projection of what the taxonomy store
// knows about one id: the id, the title, the camp tag (ACC / SAF / SKP) and category for a BDI item, the
// description, and the route the 'Open in Taxonomy' link takes. Nothing else goes in the card.

import type { PinnedData } from '../../hooks/useTaxonomyStore/slices/taxonomyDataSlice';

export type WhyCamp = 'acc' | 'saf' | 'skp';

export interface WhyNodeCardModel {
  id: string;
  title: string;
  camp: WhyCamp | null;
  /** Belief / Desire / Intention, Situation, or Policy action. */
  category: string | null;
  description: string;
  /** The node's aphorism (graph_attributes.aphorism), the one-line saying that sums it up; '' when it has none. */
  aphorism: string;
  /** In-app route for 'Open in Taxonomy'; null where there is no taxonomy page (policy actions, unresolved ids). */
  taxonomyPath: string | null;
  /** True when the taxonomy no longer holds the id (the card says so instead of showing a blank). */
  missing: boolean;
}

const CATEGORY_LABEL: Record<string, string> = { Beliefs: 'Belief', Desires: 'Desire', Intentions: 'Intention' };
const CAMP_OF_POV: Record<string, WhyCamp> = { accelerationist: 'acc', safetyist: 'saf', skeptic: 'skp' };

/** The popup is for readers, so it shows the plain-language description; the formal one only where no plain text exists. */
function readerDescription(node: { description?: string | null; plain_description?: string | null }): string {
  return node.plain_description?.trim() ? node.plain_description : node.description || '';
}

/** The node's aphorism, trimmed; '' when there is none. */
function aphorismOf(node: { graph_attributes?: { aphorism?: unknown } | null }): string {
  const a = node.graph_attributes?.aphorism;
  return typeof a === 'string' ? a.trim() : '';
}

export function whyNodeCardModel(nodeId: string, data: PinnedData | null | undefined): WhyNodeCardModel {
  if (data?.type === 'pov') {
    const camp = CAMP_OF_POV[data.pov] ?? null;
    return {
      id: nodeId, title: data.node.label, camp, category: CATEGORY_LABEL[data.node.category] ?? null,
      description: readerDescription(data.node), aphorism: aphorismOf(data.node), taxonomyPath: camp ? `/taxonomy/${camp}?node=${encodeURIComponent(nodeId)}` : null, missing: false,
    };
  }
  if (data?.type === 'situations') {
    return {
      id: nodeId, title: data.node.label, camp: null, category: 'Situation',
      description: readerDescription(data.node), aphorism: aphorismOf(data.node), taxonomyPath: `/taxonomy/sit?node=${encodeURIComponent(nodeId)}`, missing: false,
    };
  }
  if (data?.type === 'policy') {
    return { id: nodeId, title: data.policy.action, camp: null, category: 'Policy action', description: data.policy.description ?? '', aphorism: '', taxonomyPath: null, missing: false };
  }
  return { id: nodeId, title: nodeId, camp: null, category: null, description: '', aphorism: '', taxonomyPath: null, missing: true };
}
