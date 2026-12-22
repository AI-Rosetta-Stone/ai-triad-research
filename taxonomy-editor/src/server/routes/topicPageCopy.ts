// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2868 (Platform Architect, ruling t/2868#4): the page-copy slots of the request topic's wording file, for a reading page of a topic other than the default one.
// A slot is served ONLY when the registry marks it `pageCopy: true` (exactly true, t/2869). `promptInput: false` is not enough: it says what a slot is not, and a slot
// such as `steelmanVocabulary` (validation data for the debate harvest) carries it without being words a reader sees. An unmarked, unknown or newly added slot is withheld.
// The list comes from the registry, never from a list typed here. Each value is read through the topic context's own `wording(id)`, so it has already passed the registry's check.

import type { TopicContext } from '../../../../lib/topic/context.js';
import { WORDING_SLOTS, type WordingSlotId } from '../../../../lib/topic/wording.js';

/** The page-copy slots a topic holds, by slot id. The registry is a parameter only so a test can hand it a changed mark. */
export function pageCopySlots(topic: Pick<TopicContext, 'wording'>, registry: readonly { id: string; pageCopy?: true }[] = WORDING_SLOTS): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const slot of registry) {
    if (slot.pageCopy !== true) continue;
    const value = topic.wording(slot.id as WordingSlotId);
    if (value !== undefined) out[slot.id] = value;
  }
  return out;
}
