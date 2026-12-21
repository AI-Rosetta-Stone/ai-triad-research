// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S7: whether a topic is being served from the BUILT-IN manifest because its own manifest is invalid or newer than this build (t/2054's fallback).
// Read from the loader's ALREADY RECORDED state (`ctx.topic.stats()`), never by a request-time read of topic.json or storage, so the unauthenticated /health
// adds no work and cannot be used to trigger one (Security t/1969#50, condition 2). Pure: the stats object in, an answer out.

import type { TopicLoaderStats } from '../../../lib/topic/loader.js';

type Stats = Record<string, Record<string, Record<string, TopicLoaderStats>>>;

/** The recorded degradation of one topic, or null when none of its refs is degraded. Only the kind and the code leave this function, never the reason text. */
export function topicDegradation(stats: Stats, topicId: string): { kind: string; code: string } | null {
  for (const byRef of Object.values(stats[topicId] ?? {})) {
    for (const s of Object.values(byRef)) {
      if (s.degraded) return { kind: s.degraded.kind, code: s.degraded.code };
    }
  }
  return null;
}

/** The one boolean the public /health shows: the DEFAULT topic runs on the built-in manifest. No text, no kind, no id, nothing for another topic. */
export function defaultTopicDegraded(stats: Stats, defaultTopicId: string): boolean {
  return topicDegradation(stats, defaultTopicId) !== null;
}

/** The admin status view of the same fact per topic: the keys to spread into the topic's row, or none when the topic runs on its own manifest. Kind and code only, never the reason text. */
export function servedFromBuiltInView(stats: Stats, topicId: string): { servedFromBuiltIn: true; degradedKind: string; degradedCode: string } | Record<string, never> {
  const d = topicDegradation(stats, topicId);
  return d === null ? {} : { servedFromBuiltIn: true, degradedKind: d.kind, degradedCode: d.code };
}
