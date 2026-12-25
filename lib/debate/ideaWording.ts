// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3327: a saved debate records which wording of each idea it used, as a hash of the full description as loaded, so an idea
 * reworded afterwards can be told apart. Node only (the hash uses crypto, t/1591): the renderer must not import this.
 */

import { campEntries, type CampSource } from './campAccessors.js';
import { computeDescriptionHash } from './debateTestedHash.js';
import type { PovNode, SituationNode } from './taxonomyTypes.js';
import type { DebateSession } from './types.js';

type Ideas = CampSource<PovNode> & { situations?: { nodes?: readonly SituationNode[] } };

/** Adds the ids not recorded yet; the first wording a debate used stays. An id that is no loaded idea is left out. */
export function recordIdeaWording(session: DebateSession, taxonomy: Ideas, ids: Iterable<string>): void {
  const wanted = new Set([...ids].filter(id => !session.idea_wording_hashes?.[id]));
  if (wanted.size === 0) return;
  const loaded = [...campEntries<PovNode>(taxonomy).flatMap(c => c.nodes), ...(taxonomy.situations?.nodes ?? [])];
  for (const node of loaded) {
    if (!wanted.has(node.id)) continue;
    (session.idea_wording_hashes ??= {})[node.id] = computeDescriptionHash(node.description ?? '');
  }
}

/** Every idea the debate cites, in a turn or in the argument network. */
export function citedIdeaIds(session: DebateSession): string[] {
  const refs = [
    ...session.transcript.flatMap(e => e.taxonomy_refs ?? []),
    ...(session.argument_network?.nodes ?? []).flatMap(n => n.taxonomy_refs ?? []),
  ];
  return refs.map(r => (typeof r === 'string' ? r : r.node_id));
}
