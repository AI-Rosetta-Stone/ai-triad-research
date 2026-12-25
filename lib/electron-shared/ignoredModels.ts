// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3378: a model a person has declined. Without this list a refresh keeps offering it and `models:drift` stays red,
// which hides the next new model. Hand-edited in ai-models.json:
//   "ignoredModels": [{ "backend": "gemini", "apiModelId": "gemini-example", "reason": "not wanted" }]

import { getGlobalRecorder } from '../flight-recorder/index.js';
import type { ModelEntry } from '../ai-client/registry.js';

export interface IgnoredModel { backend: string; apiModelId: string; reason?: string }

const keyOf = (backend: string, apiModelId: string): string => JSON.stringify([backend, apiModelId]);

/**
 * A test for "was this model declined?". It never matches a registered model: ignoring stops an offer, it doesn't
 * remove anything. An entry without a `backend` and an `apiModelId` is skipped with a WARN.
 */
export function ignoredMatcher(entries: unknown, registered: readonly ModelEntry[]): (backend: string, apiModelId: string) => boolean {
  const list = Array.isArray(entries) ? (entries as Partial<IgnoredModel>[]) : [];
  const valid = list.filter((e) => typeof e?.backend === 'string' && typeof e?.apiModelId === 'string');
  if (valid.length !== list.length || (entries !== undefined && !Array.isArray(entries))) {
    const message = 'ai-models.json `ignoredModels` must be a list of {backend, apiModelId}; unreadable entries are not applied';
    console.warn(`[ModelDiscovery] ${message}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'model-discovery-refresh', level: 'warn', message, data: { skipped: list.length - valid.length } });
  }
  const ignored = new Set(valid.map((e) => keyOf(e.backend!, e.apiModelId!)));
  for (const m of registered) ignored.delete(keyOf(m.backend, m.apiModelId));
  return (backend, apiModelId) => ignored.has(keyOf(backend, apiModelId));
}

/**
 * The discovered list without the declined models. A declined `apiModelId` can arrive under a registered id (a newer
 * dated snapshot): the registered entry then stands as it is, so the refresh neither retargets nor removes it.
 */
export function withoutIgnored(
  backend: string,
  discovered: readonly ModelEntry[],
  registered: readonly ModelEntry[],
  isIgnored: (backend: string, apiModelId: string) => boolean,
): ModelEntry[] {
  return discovered.flatMap((m) => {
    if (!isIgnored(backend, m.apiModelId)) return [m];
    const kept = registered.find((r) => r.id === m.id);
    return kept ? [kept] : [];
  });
}
