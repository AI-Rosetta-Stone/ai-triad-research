// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3151 (FS-new-topic-flow, 'Remembered state'): nothing remembered in one topic may show in another.
// Three classes. SESSION lives in sessionStorage, so a restart clears it. USER (theme, model, panel sizes) is shared.
// TOPIC is stored under topicKey(). rememberedState.guard.test.ts lists every key the app writes, with its class.

import { isBuiltinTopic } from '@lib/debate/seatInfo';
import type { TopicContext } from '@lib/topic/browser';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { documentTopic } from './documentTopic';

/**
 * The storage key of a topic-class value. The AI topic keeps the plain key, so what people saved before topics existed
 * is still theirs. Call at read or write time, never at module top level: the topic is bound at the entry.
 */
export function topicKey(key: string): string {
  const { id } = documentTopic();
  return isBuiltinTopic({ id }) ? key : `${key}@${id}`;
}

/** Topic-class CACHES (rebuildable, never typed text): kept for the five most recently opened topics only. */
export const TOPIC_CACHE_KEYS = ['taxonomy-editor-analysis-cache', 'taxonomy-precache-versions'] as const;
const RECENT_TOPICS_KEY = 'taxonomy-editor-recent-topics';
const KEPT_TOPICS = 5;

/** Call once at the entry, after the topic is bound: records it as the newest and drops the caches of topics past the cap. */
export function rememberTopicOpened(): void {
  const { id } = documentTopic();
  try {
    const stored = JSON.parse(localStorage.getItem(RECENT_TOPICS_KEY) ?? '[]') as unknown;
    const before = Array.isArray(stored) ? stored.filter((t): t is string => typeof t === 'string' && t !== id) : [];
    const recent = [id, ...before];
    for (const old of recent.slice(KEPT_TOPICS)) {
      for (const key of TOPIC_CACHE_KEYS) localStorage.removeItem(isBuiltinTopic({ id: old as TopicContext['id'] }) ? key : `${key}@${old}`);
    }
    localStorage.setItem(RECENT_TOPICS_KEY, JSON.stringify(recent.slice(0, KEPT_TOPICS)));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'remembered-state', level: 'warn', message: 'Could not update the recent-topics list; older caches are kept',
      error: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack },
    });
  }
}
