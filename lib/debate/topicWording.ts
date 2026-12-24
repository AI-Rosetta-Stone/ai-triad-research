// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { TopicContext, WordingSlotId, WordingSlots } from '../topic/browser.js';
import type { CampSlice } from './campSlice.js';
import { isBuiltinTopic } from './seatInfo.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

/** A topic as the wording readers take it: its camps, its domain phrase and, when it came from a pack, its wording. */
export type WordedTopic = CampSlice & Partial<Pick<TopicContext, 'wording' | 'wordingSlots' | 'domainPhrase'>>;

/**
 * One wording slot for a prompt (t/3102). The pack's value when it has one. Without one, the built-in AI topic (and a caller that names no topic)
 * gets the code's text; another topic gets nothing, never the AI text (t/2740 rule 3).
 */
export function topicSlot<K extends WordingSlotId, C>(topic: WordedTopic | undefined, slot: K, codeText: C): WordingSlots[K] | C | undefined {
  const own = topic?.wording?.(slot);
  if (own !== undefined) return own;
  if (!topic) return codeText;
  if (!isBuiltinTopic(topic)) return undefined;
  // A wording file that holds some slots and lacks this one: keep the code's text, and say so (t/3102#3).
  if (topic.wordingSlots && Object.keys(topic.wordingSlots).length > 0) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-wording', level: 'warn', message: `Topic "${topic.id}" wording file has no "${slot}" slot; using the code's text`, data: { slot } });
  }
  return codeText;
}
