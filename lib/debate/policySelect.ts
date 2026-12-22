// t/2892: which policy actions the taxonomy block lists. It used to be the first N of the registry, in file order,
// so every debate saw the same 10 (retraining, AI-profit taxes, copyright) whatever its topic, under a label that said
// "most relevant to current topic". Now: rank by the share of an action's content words found in the debate topic text.
// Ties and zero scores keep registry order; when nothing matches at all the registry order is used and a WARN says so
// (a fallback, logged). The query is the topic and its background only, so the list is stable across a debate's turns
// (prefix-cache friendly). The ranking is stipulated (same lexical rank as t/2844#5/t/2851), not validated for policy ids.

import { contentWords } from './claimExtractionPipeline/priorClaimsSelector.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

export function selectPolicyActions<T extends { id: string; action: string }>(
  registry: readonly T[],
  query: string | undefined,
  limit: number,
): T[] {
  // A caller that passes no query has not opted in (the desktop callers do not yet): registry order, as before.
  if (query === undefined) return registry.slice(0, limit);
  const words = contentWords(query);
  if (words.size === 0) {
    warnFallback('the debate topic text has no content words', registry.length);
    return registry.slice(0, limit);
  }
  const scored = registry.map((p, idx) => {
    const aw = contentWords(p.action);
    let hit = 0;
    for (const w of aw) if (words.has(w)) hit++;
    return { p, idx, score: aw.size > 0 ? hit / aw.size : 0 };
  });
  if (!scored.some(x => x.score > 0)) {
    warnFallback('no policy action shares a content word with the topic', registry.length);
    return registry.slice(0, limit);
  }
  return scored.sort((a, b) => b.score - a.score || a.idx - b.idx).slice(0, limit).map(x => x.p);
}

function warnFallback(reason: string, registrySize: number): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'policy-select', level: 'warn',
    message: `policy selection fell back to registry order: ${reason} (t/2892)`,
    data: { registry_size: registrySize, reason },
  });
}
