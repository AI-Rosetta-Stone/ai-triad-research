// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Phase 2 B (t/1967, PA t/1967#7, #10): the camps of a taxonomy, read through three small functions over the taxonomy ALONE. A caller never names a camp and never
// assumes there are three: `TopicTaxonomy.camps` already holds the camps by key in the topic's declared order, and a legacy `LoadedTaxonomy` (the three named
// fields the deprecated `loadTaxonomy` returns) is read in the loader's `LEGACY_CAMP_KEYS` order, which is also the built-in topic's declared order, so the same
// call gives the same nodes on both shapes. There is no context argument: a second argument that names the topic could disagree with the taxonomy.

import type { PovNode } from './taxonomyTypes.js';
import { ActionableError } from './errors.js';
import { LEGACY_CAMP_KEYS, type LegacyCampKey } from './taxonomyLoader.js';
import { RESERVED_CAMP_KEYS } from '../topic/browser.js';

/** A camp's nodes, read-only. */
type Camp<N> = { readonly nodes: readonly N[] };
type TopicShape<N> = { readonly camps: Readonly<Record<string, Camp<N>>> };

/**
 * A taxonomy in either shape: a topic's (`camps` by key) or the legacy named fields (the loader's `LegacyCampKey`s). Generic in the node type so a structural view
 * (readonly arrays, a test double) reads the same way as the real one. Both arms go with the legacy shape (t/1967, last slice).
 */
export type CampSource<N = PovNode> = TopicShape<N> | { readonly [K in LegacyCampKey]?: Camp<N> };

const hasCamps = <N>(t: CampSource<N>): t is TopicShape<N> => 'camps' in t && t.camps !== undefined && t.camps !== null;

/**
 * Each camp's key and selectable nodes, camps in declared order. A legacy field that is absent is not listed, so a PARTIAL test double has fewer camps; a source that
 * yields NO camp at all (neither shape, or `camps` undefined) is an ActionableError, because a debate would otherwise run with no camp nodes and say nothing.
 */
export function campEntries<N = PovNode>(taxonomy: CampSource<N>): { key: string; nodes: readonly N[] }[] {
  const entries = hasCamps(taxonomy)
    ? Object.entries(taxonomy.camps).map(([key, camp]) => ({ key, nodes: camp.nodes }))
    : LEGACY_CAMP_KEYS.flatMap(key => {
      const camp = (taxonomy as Partial<Record<LegacyCampKey, Camp<N>>>)[key];
      return camp ? [{ key: key as string, nodes: camp.nodes ?? [] }] : [];
    });
  if (entries.length === 0) {
    throw new ActionableError({
      goal: 'Read the camps of a taxonomy',
      problem: 'the taxonomy has no camps: it has neither a `camps` map nor any of the legacy camp fields',
      location: 'campAccessors.campEntries',
      nextSteps: ['Pass the TopicTaxonomy from loadTaxonomyIn(ctx, repoRoot) or the LoadedTaxonomy from loadTaxonomy(repoRoot)', 'A debate with no camp nodes must not run silently'],
    });
  }
  return entries;
}

/** Every camp's selectable nodes in one array, camps in declared order. */
export function allCampNodes<N = PovNode>(taxonomy: CampSource<N>): N[] {
  return campEntries(taxonomy).flatMap(c => [...c.nodes]);
}

/** One camp's selectable nodes. A key the taxonomy does not have is an ActionableError, never an empty list, so no caller silently reads an empty camp. */
export function campNodes<N = PovNode>(taxonomy: CampSource<N>, key: string): readonly N[] {
  const entries = campEntries(taxonomy);
  const entry = entries.find(c => c.key === key);
  if (entry) return entry.nodes;
  throw new ActionableError({
    goal: 'Read the nodes of one camp of a taxonomy',
    problem: `the taxonomy has no camp "${key}" (it has: ${entries.map(c => c.key).join(', ')})`,
    location: 'campAccessors.campNodes',
    nextSteps: ['Take the key from campEntries(taxonomy) or from the topic context, not from a literal'],
  });
}

/**
 * The nodes of one SPEAKER's camp (t/1967 slice 2a, PA t/1967#14): empty for a reserved id that is a speaker but never a camp (`user`, or `situations`), the camp's
 * nodes for a camp, and an ActionableError for anything else. It replaces `taxonomy[pov]?.nodes ?? []`, which hid both a reserved id AND a wrong key.
 */
export function speakerCampNodes<N = PovNode>(taxonomy: CampSource<N>, speakerId: string): readonly N[] {
  if (RESERVED_CAMP_KEYS.includes(speakerId)) return [];
  return campNodes(taxonomy, speakerId);
}
