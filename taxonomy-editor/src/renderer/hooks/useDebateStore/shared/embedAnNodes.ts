// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Embedding of newly extracted claims, moved out of argumentNetwork.ts (file-size limit).

import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { DebateSession } from '../../../types/debate';

interface EmbeddableNode {
  text: string;
  attribution_text_genus?: string;
  embedding?: number[];
  attribution_embedding?: number[];
}

/** One embedding call; a failure is a WARN with `failMessage` and leaves the vector unset. */
async function embedTextOrWarn(text: string, debateId: string, failMessage: string): Promise<number[] | undefined> {
  try {
    const { vector } = await api.computeQueryEmbedding(text.slice(0, 300));
    if (vector && vector.length > 0) return vector;
  } catch (e) { getGlobalRecorder()?.record({ type: 'system.error', debate_id: debateId, component: 'debate-store', level: 'warn', message: failMessage, error: { name: (e as Error).name ?? 'Error', message: String(e), stack: (e as Error).stack } }); }
  return undefined;
}

export async function embedNewAnNodes(newNodes: EmbeddableNode[], debate: DebateSession): Promise<void> {
    // Embed new AN nodes for AN-based taxonomy relevance scoring (non-blocking)
    for (const node of newNodes) {
      const vector = await embedTextOrWarn(node.text, debate.id, 'AN node embedding failed');
      if (vector) node.embedding = vector;
      if (node.attribution_text_genus) {
        const genusVector = await embedTextOrWarn(node.attribution_text_genus, debate.id, 'AN node genus embedding failed');
        if (genusVector) node.attribution_embedding = genusVector;
      }
    }
}
