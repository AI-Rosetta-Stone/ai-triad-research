// t/2892: which policy actions the taxonomy block lists. It used to be the first N of the registry, in file order,
// so every debate saw the same 10 (retraining, AI-profit taxes, copyright) whatever its topic, under a label that said
// "most relevant to current topic". Now: rank by the share of an action's content words found in the debate topic text.
// Ties and zero scores keep registry order; when nothing matches at all the registry order is used and a WARN says so
// (a fallback, logged). The query is the topic and its background only, so the list is stable across a debate's turns
// (prefix-cache friendly). The ranking is stipulated (same lexical rank as t/2844#5/t/2851), not validated for policy ids.

import { contentWords } from './claimExtractionPipeline/priorClaimsSelector.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

/** `policies` is the list to show; `matched` is how many of its first entries share a content word with the query (the rest are registry-order filler and must not be starred). */
export interface PolicySelection<T> { policies: T[]; matched: number }

/** URLs carry no topic words ("https", the host): the query is the text around them (t/2892, CL 2: 12 of 65 stored topics are URL-only). */
export function policyQueryText(parts: readonly (string | undefined)[]): string {
  return parts.filter((p): p is string => !!p).join(' ').replace(/https?:\/\/\S+/gi, ' ');
}

export function selectPolicyActions<T extends { id: string; action: string }>(
  registry: readonly T[],
  query: string | undefined,
  limit: number,
): PolicySelection<T> {
  // A caller that passes no query has not opted in (the desktop callers do not yet): registry order, as before.
  if (query === undefined) return { policies: registry.slice(0, limit), matched: Math.min(limit, registry.length) };
  const words = contentWords(query);
  if (words.size === 0) {
    warnFallback('the debate topic text has no content words', registry.length);
    return { policies: registry.slice(0, limit), matched: 0 };
  }
  const scored = registry.map((p, idx) => {
    const aw = contentWords(p.action);
    let hit = 0;
    for (const w of aw) if (words.has(w)) hit++;
    return { p, idx, score: aw.size > 0 ? hit / aw.size : 0 };
  });
  if (!scored.some(x => x.score > 0)) {
    warnFallback('no policy action shares a content word with the topic', registry.length);
    return { policies: registry.slice(0, limit), matched: 0 };
  }
  const top = scored.sort((a, b) => b.score - a.score || a.idx - b.idx).slice(0, limit);
  return { policies: top.map(x => x.p), matched: top.filter(x => x.score > 0).length };
}

function warnFallback(reason: string, registrySize: number): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'policy-select', level: 'warn',
    message: `policy selection fell back to registry order: ${reason} (t/2892)`,
    data: { registry_size: registrySize, reason },
  });
}
