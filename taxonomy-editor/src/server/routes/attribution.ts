// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3297 — POST /api/argument-network/attribution: server-side per-claim taxonomy attribution.
// The DECOUPLED sibling of /api/taxonomy/relevant-nodes (t/3257). Both score AN claims against the
// SAME ~4144-node corpus, in different phases of a debate turn (relevance pre-turn, attribution
// post-turn extraction). Before this endpoint the client re-derived the corpus locally for
// attribution alone — the last remaining reason it fetched the ~400MB synthetic corpus. Moving
// attribution server-side (a SECOND caller of the exact pure fn — computeClaimTaxonomyAttribution,
// no reimplementation, parity by construction) lets the corpus stay server-only.
//
// PARITY CONTRACT: given the same corpus + speakerPov + claim embeddings, this endpoint's per-claim
// ClaimTaxonomyAttribution === today's client computeClaimTaxonomyAttribution output. The client
// re-applies `attributions[node.id]` to node.claim_taxonomy_attribution verbatim.
//
// The corpus (nodeEmbeddings + povNodes) comes from the shared, main-pinned, process-memoized
// getAssembledCorpus — identical to what relevant-nodes scores against, so relevance and attribution
// can never disagree about which corpus a claim was compared to (the coherence goal, t/3297#9/#10).

import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { log } from '../logger.js';
import { getAssembledCorpus } from './corpusAssemblyCache.js';
import { isCampKey } from '../topicCamps.js';
import { computeClaimTaxonomyAttribution } from '../../../../lib/debate/argumentNetwork/attribution.js';
import type { ArgumentNetworkNode, ClaimTaxonomyAttribution } from '../../../../lib/debate/types.js';

/** The minimal claim shape the attribution fn reads (id + one of the two embeddings) plus the field
 *  it writes back. Cast to ArgumentNetworkNode for the pure fn — it touches only these members. */
interface AttributionClaim {
  id: string;
  embedding?: number[];
  attribution_embedding?: number[];
  claim_taxonomy_attribution?: ClaimTaxonomyAttribution;
  /** The camp whose view a steelman claim restates (t/3044); the fn attributes it to that camp's nodes. */
  steelman_of?: string | null;
}

interface AttributionBody {
  pov: string;
  claims: AttributionClaim[];
  topN?: number;
}

export function registerAttributionRoutes(r: Router, ctx: ServerCtx): void {
  const { post } = r;

  post('/api/argument-network/attribution', async (_req, res, body) => {
    try {
      const b = (body ?? {}) as AttributionBody;
      const { pov } = b;
      // The speaker camp is the full POV file name; the topic context says which names are camps (t/1969 S3), resolved once per request.
      const topic = await ctx.topic.current();
      if (!isCampKey(topic, pov)) { error(res, `Invalid or missing pov (expected ${topic.campKeyList('|')})`, 400); return; }
      if (!Array.isArray(b.claims)) { error(res, 'Missing claims (expected array)', 400); return; }

      const steelmanned = steelmanCamps(topic, b.claims);
      if (!steelmanned) { error(res, `Invalid steelman_of (expected ${topic.campKeyList('|')})`, 400); return; }

      // Candidate set = every node of the speaker's camp and of each steelmanned camp (all BDI categories). The fn picks a claim's camp by steelman_of ?? speakerPov.
      const { nodeEmbeddings, candidateNodeIds } = await candidatesFor([pov, ...steelmanned]);

      const claims = b.claims;
      // Mutates each claim in place (sets claim_taxonomy_attribution); returns a diagnostics summary.
      const summary = computeClaimTaxonomyAttribution(
        claims as unknown as ArgumentNetworkNode[],
        pov,
        nodeEmbeddings,
        candidateNodeIds,
        typeof b.topN === 'number' ? b.topN : undefined,
      );

      // Per-claim attribution the client re-applies verbatim to its AN nodes.
      const attributions: Record<string, ClaimTaxonomyAttribution> = {};
      for (const c of claims) {
        if (c.claim_taxonomy_attribution) attributions[c.id] = c.claim_taxonomy_attribution;
      }

      log.api.info(
        {
          component: 'api', route: 'argument-network/attribution', pov,
          claims: claims.length, attributed: summary.attributed, unattributed: summary.unattributed,
        },
        'attribution served',
      );
      json(res, {
        attributions,
        summary: {
          attributed: summary.attributed,
          unattributed: summary.unattributed,
          missing_embedding: summary.missing_embedding,
          novel_argument: summary.novel_argument,
          // t/3323: per-claim decisions feed the client's ExtractionTimelinePanel
          // (attribution_decisions). Already computed on the ClaimAttributionResult — include, don't drop.
          decisions: summary.decisions,
        },
      });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'server', level: 'error',
        message: 'Failed to compute claim attribution',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      log.api.error({ component: 'api', route: 'argument-network/attribution', err: String(err) }, 'attribution failed');
      error(res, String(err), (err as { statusCode?: number }).statusCode ?? 500);
    }
  });
}

/** The camps the claims restate (t/3061); null when a claim names something that is not a camp of the topic. An empty value is no steelman. */
function steelmanCamps(topic: Parameters<typeof isCampKey>[0], claims: AttributionClaim[]): string[] | null {
  const camps = new Set<string>();
  for (const claim of claims) {
    if (!claim.steelman_of) { delete claim.steelman_of; continue; }
    if (!isCampKey(topic, claim.steelman_of)) return null;
    camps.add(claim.steelman_of);
  }
  return [...camps];
}

/** The candidate nodes and their vectors for these camps, from the corpus shared with /api/taxonomy/relevant-nodes (main-pinned, process-memoized). */
async function candidatesFor(povs: string[]) {
  const corpora = await Promise.all([...new Set(povs)].map((p) => getAssembledCorpus(p)));
  return {
    nodeEmbeddings: Object.assign({}, ...corpora.map((c) => c.nodeEmbeddings)) as (typeof corpora)[number]['nodeEmbeddings'],
    candidateNodeIds: new Set(corpora.flatMap((c) => c.povNodes.map((n) => n.id))),
  };
}
