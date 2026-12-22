// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Which taxonomy nodes a debate cites, and where (t/1683, docs/ux/debate-why-tab.md §7).
 *
 * One pure function shared by the diagnostics Grounding panel and the synthesis Why tab, so the two cannot
 * disagree. The references are stored (each entry's `taxonomy_refs[]` has `node_id` and `relevance`); the node
 * label and testing tier are not, so the caller injects them through `lookup` at render time.
 */
import type { TranscriptEntry } from './types/session.js';
import type { CampSlice } from './campSlice.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // only for the deprecated one-argument groundingCategory wrapper

export type GroundingTier = 'well_tested' | 'contested' | 'cited' | 'untested';
export type GroundingCategory = 'beliefs' | 'desires' | 'intentions' | 'situations' | 'other';

export interface GroundingLookup {
  label(id: string): string | undefined;
  tier(id: string): GroundingTier | undefined;
}

export interface GroundingRef {
  entryId: string;
  /** 0-based position in the FULL transcript (also when `speakers` filters entries out), so the label is turnLabel(index). */
  index: number;
  /** The stored speaker id, as is ('accelerationist', 'moderator', ...). The caller maps it to a display name. */
  speaker: string;
  relevance: string;
}

export interface GroundingNode {
  id: string;
  /** The lookup's label, or the node id itself when the lookup has none or a blank one (see `labelKnown`). */
  label: string;
  labelKnown: boolean;
  tier?: GroundingTier;
  category: GroundingCategory;
  /** One per reference, in transcript order. An entry that cites the node twice contributes two. */
  refs: GroundingRef[];
}

export interface GroundingOptions {
  /** Count only entries from these speakers. Absent: every speaker. */
  speakers?: readonly string[];
  /** Called once per node id the lookup has no label for. */
  onUnknownLabel?: (id: string) => void;
  /** The debate topic's camps (t/2778): a node of one of their prefixes gets its BDI category. */
  camps: CampSlice;
}

type GroundingEntry = Pick<TranscriptEntry, 'id' | 'speaker'> & { taxonomy_refs?: readonly { node_id?: unknown; relevance?: unknown }[] | null };

const BDI_CATEGORIES = ['beliefs', 'desires', 'intentions'] as const;

/** The category from a `{pov}-{category}-{NNN}` id; `sit-*` is situations; anything else (cc-*, odd ids) is other. */
/** @deprecated [topic-wrapper] Reads the built-in AI context; use groundingCategoryIn(camps, nodeId). */
export function groundingCategory(nodeId: string): GroundingCategory {
  return groundingCategoryIn(BUILTIN_AI_CONTEXT, nodeId);
}

/** groundingCategory for a topic (t/2778): a node of one of `camps`' prefixes gets its BDI category. */
export function groundingCategoryIn(camps: CampSlice, nodeId: string): GroundingCategory {
  if (nodeId.startsWith('sit-')) return 'situations';
  const part = nodeId.split('-')[1];
  return (BDI_CATEGORIES as readonly string[]).includes(part ?? '') && isCampNodeId(nodeId, camps) ? (part as GroundingCategory) : 'other';
}

/** Whether an id starts with one of the topic's camp node prefixes (t/2778). */
function isCampNodeId(nodeId: string, camps: CampSlice): boolean {
  return camps.camps.some(c => nodeId.startsWith(c.nodePrefix));
}

export function groundingFor(
  transcript: readonly GroundingEntry[],
  lookup: GroundingLookup,
  opts: GroundingOptions,
): { nodes: GroundingNode[] } {
  const byId = new Map<string, GroundingNode>();
  transcript.forEach((entry, index) => {
    if (opts.speakers && !opts.speakers.includes(entry.speaker)) return;
    for (const ref of entry.taxonomy_refs ?? []) {
      const id = ref.node_id;
      if (typeof id !== 'string' || id === '') continue;
      let node = byId.get(id);
      if (!node) {
        const found = lookup.label(id);
        const label = typeof found === 'string' && found.trim() !== '' ? found : undefined; // a blank label tells the reader nothing: unknown
        const tier = lookup.tier(id);
        if (label === undefined) opts.onUnknownLabel?.(id);
        node = { id, label: label ?? id, labelKnown: label !== undefined, ...(tier ? { tier } : {}), category: groundingCategoryIn(opts.camps, id), refs: [] };
        byId.set(id, node);
      }
      node.refs.push({ entryId: entry.id, index, speaker: entry.speaker, relevance: typeof ref.relevance === 'string' ? ref.relevance : '' });
    }
  });
  return { nodes: [...byId.values()] };
}
