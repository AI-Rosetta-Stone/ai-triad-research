// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3353: a speaker's display label under the topic on screen. `resolveSpeaker` (t/2242,
// shared/SpeakerIdentity) is the source of truth for persona aliases and the non-POV
// participants, but its labels only know the AI table; this overlays the topic's own seat
// label on the resolved id, so a pack topic shows its camps' names, never the AI camp names
// (or a titlecased id). The built-in AI topic resolves through the same POVER_INFO entry it
// always did, byte for byte.

import { seatInfoFor } from '@lib/debate/seatInfo';
import type { TopicContext } from '@lib/topic/browser';
import { resolveSpeaker } from '../shared/SpeakerIdentity';

/**
 * The speaker's label under `topic`: the topic's seat label when the topic has that seat,
 * otherwise `resolveSpeaker`'s label (persona alias, non-POV participant, titlecased id).
 */
export function topicSpeakerLabel(topic: TopicContext, speaker: string): string {
  const resolved = resolveSpeaker(speaker);
  return seatInfoFor(topic)[resolved.id]?.label ?? resolved.label;
}