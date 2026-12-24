// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3126 (TL t/3119#7 item 1): THE seat list of a topic. The debate store, the debate UI and chat read this; none builds its own.
// For the built-in AI topic the keys, order, labels and colours are those of AI_POVERS and POVER_INFO.

import { useMemo } from 'react';
import { seatInfoFor } from '@lib/debate/seatInfo';
import type { SpeakerId } from '@lib/debate/types';
import type { TopicContext } from '@lib/topic/browser';
import { campColorRef } from './campColors';
import { useTopic } from './TopicProvider';

export type SeatKey = Exclude<SpeakerId, 'user'>;

export interface Seat {
  key: SeatKey;
  label: string;
  /** The camp's node-id prefix ('acc'): what its colour tokens and `data-camp` marks are named after. */
  prefix: string;
  /** A CSS colour reference, for inline styles. */
  color: string;
}

/** The topic's seats, in debate order (the manifest's declared order). */
export function topicSeats(topic: TopicContext): readonly Seat[] {
  const info = seatInfoFor(topic);
  return topic.camps.map((camp) => ({ key: camp.key as SeatKey, label: info[camp.key]?.label ?? camp.label, prefix: camp.prefix, color: campColorRef(camp.prefix) }));
}

/** The seat keys alone, for code that filters or orders speakers. */
export function seatKeys(topic: TopicContext): readonly SeatKey[] {
  return topic.camps.map((camp) => camp.key as SeatKey);
}

export function useTopicSeats(): readonly Seat[] {
  const topic = useTopic();
  return useMemo(() => topicSeats(topic), [topic]);
}
