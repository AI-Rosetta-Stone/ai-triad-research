// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { TopicContext, WordingSlotId, WordingSlots } from '../topic/browser.js';
import type { CampSlice } from './campSlice.js';
import { isBuiltinTopic } from './seatInfo.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

/** A topic as the wording readers take it: its camps, its domain phrase and, when it came from a pack, its wording. */
export type WordedTopic = CampSlice & Partial<Pick<TopicContext, 'wording' | 'wordingSlots' | 'domainPhrase'>>;

/** The slots already reported per wording file, so a debate warns once and not on every prompt. */
const warned = new WeakMap<object, Set<string>>();

/** A wording file that holds some slots and lacks this one (or one of its keys): the reader falls back, and says so (t/3102#3, t/3107). */
export function warnSlotFallback(topic: Pick<WordedTopic, 'id' | 'wordingSlots'>, slot: string, fallback = "the code's text"): void {
  if (!topic.wordingSlots || Object.keys(topic.wordingSlots).length === 0) return;
  const seen = warned.get(topic.wordingSlots) ?? new Set<string>();
  if (seen.has(slot)) return;
  warned.set(topic.wordingSlots, seen.add(slot));
  getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-wording', level: 'warn', message: `Topic "${topic.id}" wording file has no "${slot}" slot; using ${fallback}`, data: { slot } });
}

/**
 * One wording slot for a prompt (t/3102). The pack's value when it has one. Without one, the built-in AI topic (and a caller that names no topic)
 * gets the code's text; another topic gets nothing, never the AI text (t/2740 rule 3).
 */
export function topicSlot<K extends WordingSlotId, C>(topic: WordedTopic | undefined, slot: K, codeText: C): WordingSlots[K] | C | undefined {
  const own = topic?.wording?.(slot);
  if (own !== undefined) return own;
  if (!topic) return codeText;
  if (!isBuiltinTopic(topic)) return undefined;
  warnSlotFallback(topic, slot);
  return codeText;
}
