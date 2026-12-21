// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 B2 group 3b (PA ruling t/2170#63): the source-evidence index of a NON-default topic, cached PER TOPIC. The default topic keeps its own module-local cache in routes/sources.ts,
// untouched. The entry is the same for every caller (the key is the topic id, with no caller in it), so the read it holds MUST be pinned to the base ref by the code that supplies it.
//  - two topics never share an entry; an entry lives `ttlMs`; at most `maxTopics` are kept;
//  - concurrent misses share ONE read (the in-flight promise is the entry); a read that fails drops its entry, so the next request reads again and a failure is never served from cache;
//  - an absent file (null) is cached for the ttl like any value.

export interface TopicEvidenceIndexCache {
  get(topicId: string, read: () => Promise<unknown | null>): Promise<unknown | null>;
  clear(): void;
}

export function createTopicEvidenceIndexCache(opts: { ttlMs?: number; maxTopics?: number; now?: () => number } = {}): TopicEvidenceIndexCache {
  const ttlMs = opts.ttlMs ?? 60_000;
  const maxTopics = opts.maxTopics ?? 32;
  const now = opts.now ?? Date.now;
  const entries = new Map<string, { promise: Promise<unknown | null>; at: number }>();
  return {
    get(topicId, read) {
      const hit = entries.get(topicId);
      if (hit && now() - hit.at < ttlMs) return hit.promise;
      const entry = { promise: read(), at: now() };
      entries.delete(topicId);
      entries.set(topicId, entry);
      entry.promise.catch(() => { if (entries.get(topicId) === entry) entries.delete(topicId); }); // a failed read is never cached
      while (entries.size > maxTopics) entries.delete(entries.keys().next().value as string);
      return entry.promise;
    },
    clear: () => entries.clear(),
  };
}
