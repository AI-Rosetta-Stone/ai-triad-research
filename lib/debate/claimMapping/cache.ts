// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The relation cache of claim-extraction spec r5 step 7 (t/1272, W8): a result is keyed by everything that decides it,
 * (claim, node id, node hash, judge model, prompt hash). A changed claim, a changed node text, another model or another
 * prompt is a different key and misses. Errors are never cached.
 */

import { createHash } from 'node:crypto';
import type { Relation } from './relation.js';
import type { RelationNode } from './relation.js';

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const asText = (v: string | readonly string[] | undefined): string => (v === undefined ? '' : typeof v === 'string' ? v : v.join('\n'));

/** Hash of the node text the judge sees: label, definition, includes, excludes. The id is not part of it (it is its own key part). */
export function nodeHash(node: RelationNode): string {
  return sha256(JSON.stringify([node.label, node.definition, asText(node.includes), asText(node.excludes)]));
}

/**
 * The claim part of a key: the claim's own hash plus the hashes of the evidence it is judged with, so a claim whose cited
 * text changed misses. `evidenceHashes` are the records' `textSha256` values, in order.
 */
export function claimIdentity(claimHash: string, evidenceHashes: readonly string[]): string {
  return sha256(JSON.stringify([claimHash, evidenceHashes]));
}

export interface RelationKeyParts {
  /** {@link claimIdentity} of the claim (or of its repaired text). */
  claim: string;
  nodeId: string;
  nodeHash: string;
  /** The relation judge model. */
  model: string;
  promptHash: string;
}

export function relationKey(p: RelationKeyParts): string {
  return [p.claim, p.nodeId, p.nodeHash, p.model, p.promptHash].join('|');
}

export interface CachedRelation { relation: Relation; why: string }

export interface RelationCache {
  get(key: string): CachedRelation | undefined;
  set(key: string, value: CachedRelation): void;
}

export function createMemoryRelationCache(): RelationCache & { size(): number } {
  const m = new Map<string, CachedRelation>();
  return { get: k => m.get(k), set: (k, v) => void m.set(k, v), size: () => m.size };
}
