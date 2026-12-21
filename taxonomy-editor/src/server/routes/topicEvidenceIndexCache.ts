// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 B2 group 3b: the source-evidence index of a NON-default topic, cached PER TOPIC. The default topic keeps its own module-local cache in routes/sources.ts, untouched; two topics
// never share an entry (the key is the topic id), an entry lives `ttlMs`, and a failed read is never cached (the next request reads again). At most `maxTopics` entries are kept, so a
// site with many topics cannot grow it without bound. An absent file (null) is cached too, for the same ttl.

export interface TopicEvidenceIndexCache {
  get(topicId: string, read: () => Promise<unknown | null>): Promise<unknown | null>;
  clear(): void;
}

export function createTopicEvidenceIndexCache(opts: { ttlMs?: number; maxTopics?: number; now?: () => number } = {}): TopicEvidenceIndexCache {
  const ttlMs = opts.ttlMs ?? 60_000;
  const maxTopics = opts.maxTopics ?? 32;
  const now = opts.now ?? Date.now;
  const entries = new Map<string, { value: unknown | null; at: number }>();
  return {
    async get(topicId, read) {
      const hit = entries.get(topicId);
      if (hit && now() - hit.at < ttlMs) return hit.value;
      const value = await read(); // a throw is not cached
      entries.delete(topicId);
      entries.set(topicId, { value, at: now() });
      while (entries.size > maxTopics) entries.delete(entries.keys().next().value as string);
      return value;
    },
    clear: () => entries.clear(),
  };
}
