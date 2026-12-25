// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Centralized node ID prefix detection and utilities.
 * Single source of truth for ID prefix → POV mapping.
 * Phase 2A of the Node ID migration changes the constants here only.
 */

import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';
import type { CampSlice } from './campSlice.js';

// ── Prefix → POV mapping: read from the topic context (phase 2, t/2061) ──

/**
 * POV node ID prefixes of the built-in AI topic. Key = prefix (including trailing hyphen), value = POV name.
 * @deprecated [topic-wrapper] A legacy export for current importers (t/1967 AC2): it reads the built-in AI context. Code that serves a topic takes a TopicContext and
 * uses the *In functions below; the last slice of t/1967 removes this.
 */
export const POV_PREFIXES: Record<string, string> = Object.fromEntries(BUILTIN_AI_CONTEXT.camps.map(c => [c.nodePrefix, c.key]));

/** Situation node ID prefix. */
export const SITUATION_PREFIX = 'sit-';

/** Conflict node ID prefix. */
export const CONFLICT_PREFIX = 'conflict-';

/** Category slug within POV IDs (e.g., the 'desires' in 'acc-desires-001'). */
export const CATEGORY_SLUGS: Record<string, string> = {
  'desires': 'Desires',
  'beliefs': 'Beliefs',
  'intentions': 'Intentions',
};

// ── Situation ID detection ───────────────────────────────

/** Check if a node ID is a situation node. Legacy cc- IDs must be resolved via normalizeNodeId first. */
export function isSituationId(id: string): boolean {
  return id.startsWith(SITUATION_PREFIX);
}

// ── ID → POV resolution ──────────────────────────────────

/**
 * Get the POV from a node ID prefix.
 * Returns the POV string ('accelerationist', 'safetyist', 'skeptic', 'situations')
 * or null if the ID format is unrecognized.
 */
export function nodePovFromIdIn(ctx: CampSlice, id: string): string | null {   // t/2778: the camps only, so a page context or the engine's slice fits
  for (const camp of ctx.camps) {
    if (id.startsWith(camp.nodePrefix)) return camp.key;
  }
  if (isSituationId(id)) return 'situations';
  if (id.startsWith(CONFLICT_PREFIX)) return 'conflicts';
  return null;
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use nodePovFromIdIn(ctx, id). */
export function nodePovFromId(id: string): string | null {
  return nodePovFromIdIn(BUILTIN_AI_CONTEXT, id);
}

/**
 * Get the node type from an ID prefix.
 * Returns 'pov' for POV nodes, 'situation' for situation nodes, 'conflict' for conflict nodes, or null.
 */
export function nodeTypeFromIdIn(ctx: TopicContext, id: string): 'pov' | 'situation' | 'conflict' | null {
  for (const camp of ctx.camps) {
    if (id.startsWith(camp.nodePrefix)) return 'pov';
  }
  if (isSituationId(id)) return 'situation';
  if (id.startsWith(CONFLICT_PREFIX)) return 'conflict';
  return null;
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use nodeTypeFromIdIn(ctx, id). */
export function nodeTypeFromId(id: string): 'pov' | 'situation' | 'conflict' | null {
  return nodeTypeFromIdIn(BUILTIN_AI_CONTEXT, id);
}

/**
 * Check if an ID belongs to a specific POV.
 */
export function isNodeOfPovIn(ctx: TopicContext, id: string, pov: string): boolean {
  return nodePovFromIdIn(ctx, id) === pov;
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use isNodeOfPovIn(ctx, id, pov). */
export function isNodeOfPov(id: string, pov: string): boolean {
  return isNodeOfPovIn(BUILTIN_AI_CONTEXT, id, pov);
}

// Legacy ID normalization lives in index.ts (normalizeNodeId).
// It handles goals→desires/data→beliefs/methods→intentions BDI category renames.
// WARNING: cc- and sit- are SEPARATE node namespaces with colliding numeric
// suffixes (cc-001 ≠ sit-001). Never map cc-NNN → sit-NNN.

// ── Fuzzy ID correction ─────────────────────────────────

/**
 * Attempt to correct a hallucinated node ID against a set of known valid IDs.
 *
 * LLMs sometimes "helpfully" transform node IDs by adding or swapping prefixes:
 *   sit-cc-040 → cc-040   (added sit- prefix to a cross-cutting node)
 *   pov-sit-001 → sit-001  (added pov- prefix)
 *   cc-sit-051 → sit-051   (swapped prefix)
 *
 * Returns the corrected ID if a match is found, or null if no correction is possible.
 */
export function fuzzyCorrectNodeIdIn(ctx: Pick<TopicContext, 'camps'>, badId: string, knownIds: Set<string>): string | null {
  // Direct match — not actually bad
  if (knownIds.has(badId)) return badId;

  // The camp prefixes of the topic ('acc|saf|skp' for the AI topic), escaped: safety does not depend on every context having passed the manifest parser's prefix rule.
  const camps = ['cc', ...ctx.camps.map(c => c.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))].join('|');
  // Strip common hallucinated prefix combinations
  const prefixStripped = badId
    .replace(new RegExp(`^sit-(${camps})-`), '$1-')   // sit-cc-040 → cc-040
    .replace(/^(cc|pov)-(sit)-/, '$2-')          // cc-sit-051 → sit-051
    .replace(new RegExp(`^pov-(${camps})-`), '$1-')    // pov-cc-040 → cc-040
    .replace(/^sit-pol-/, 'pol-')                 // sit-pol-123 → pol-123
    .replace(/^pol-sit-/, 'sit-');                // pol-sit-001 → sit-001
  if (prefixStripped !== badId && knownIds.has(prefixStripped)) return prefixStripped;

  // Try known prefixes against the numeric suffix
  // e.g., "sit-cc-040" → suffix "040" → try "cc-040"
  const suffixMatch = badId.match(/-(\d{2,4})$/);
  if (suffixMatch) {
    const suffix = suffixMatch[1];
    const candidates = [...knownIds].filter(id => id.endsWith('-' + suffix));
    if (candidates.length === 1) return candidates[0];
  }

  return null;
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use fuzzyCorrectNodeIdIn(ctx, badId, knownIds). */
export function fuzzyCorrectNodeId(badId: string, knownIds: Set<string>): string | null {
  return fuzzyCorrectNodeIdIn(BUILTIN_AI_CONTEXT, badId, knownIds);
}

/**
 * Validate and correct an array of node IDs against known valid IDs.
 * Returns a sanitized array with invalid IDs either corrected or removed.
 * Also returns arrays of corrections and removals for diagnostics.
 */
export function sanitizeNodeIdsIn(
  ctx: Pick<TopicContext, 'camps'>,
  ids: string[],
  knownIds: Set<string>,
): { sanitized: string[]; corrections: { from: string; to: string }[]; removed: string[] } {
  const sanitized: string[] = [];
  const corrections: { from: string; to: string }[] = [];
  const removed: string[] = [];

  for (const id of ids) {
    if (typeof id !== 'string') {
      // LLM response is missing the node_id field or returned a non-string — drop and warn (t/3927)
      console.warn(`[sanitizeNodeIds] dropping non-string node_id (got ${id === null ? 'null' : typeof id}); model response may be missing the node_id field`);
      removed.push(`(non-string:${id === null ? 'null' : typeof id})`);
      continue;
    }
    if (knownIds.has(id)) {
      sanitized.push(id);
    } else {
      const corrected = fuzzyCorrectNodeIdIn(ctx, id, knownIds);
      if (corrected) {
        sanitized.push(corrected);
        corrections.push({ from: id, to: corrected });
      } else {
        removed.push(id);
      }
    }
  }

  return { sanitized, corrections, removed };
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use sanitizeNodeIdsIn(ctx, ids, knownIds). */
export function sanitizeNodeIds(
  ids: string[],
  knownIds: Set<string>,
): { sanitized: string[]; corrections: { from: string; to: string }[]; removed: string[] } {
  return sanitizeNodeIdsIn(BUILTIN_AI_CONTEXT, ids, knownIds);
}
