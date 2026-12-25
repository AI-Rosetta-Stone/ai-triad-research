// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3351: the diagnostics screens' one answer to "which camps does this topic have, what are they called and what colour are they".
// Everything comes from the topic on screen; for the built-in AI topic the names and colours are those the screens showed before.

import { useMemo } from 'react';
import { createPovMeta } from '@lib/electron-shared/povMeta';
import { isBuiltinTopic } from '@lib/debate/seatInfo';
import type { TopicContext } from '@lib/topic/browser';
import { useTopic } from '../../topic/TopicProvider';
import { topicSeats, type Seat } from '../../topic/seats';
import { humanizeSpeakerIds } from '../../utils/humanizeSpeakers';
import { roleSpeakerLabel } from './speakerRoleLabel';

export interface CampFacts {
  /** The camp keys in debate order. */
  keys: readonly string[];
  seats: readonly Seat[];
  /** For `resolveSpeaker`: the seats of a topic with camps of its own, undefined for the built-in topic. */
  ownSeats: readonly Seat[] | undefined;
  /** The camp's label, or the id itself when the topic has no such camp. */
  name: (id: string) => string;
  /** Camp key to CSS colour. Situations is not in it. */
  colors: Record<string, string>;
  color: (id: string, fallback: string) => string;
  /** The colour of the camp a node id belongs to. */
  nodeColor: (nodeId: string) => string;
  /** The camp key a node id belongs to, 'situations' for a situation node, '' for neither. */
  nodeCamp: (nodeId: string) => string;
  /** The window views' speaker name. `entryType` picks a debate-written entry's role (t/2463). */
  speakerLabel: (speaker: string, entryType?: string) => string;
  /** The side panel's speaker name: the role comes first, and the person is 'You'. */
  panelSpeakerLabel: (speaker: string, entryType?: string) => string;
  /** Swaps the built-in topic's internal persona ids for camp names; another topic's text is left alone. */
  humanize: (text: string) => string;
}

export function campFacts(topic: TopicContext): CampFacts {
  const seats = topicSeats(topic);
  const povMeta = createPovMeta(topic);
  const byKey = new Map<string, Seat>(seats.map(s => [s.key, s]));
  const builtin = isBuiltinTopic(topic);
  const label = (id: string): string | undefined => byKey.get(id)?.label;
  const name = (id: string): string => label(id) ?? id;
  const colors = Object.fromEntries(seats.map(s => [s.key, s.color]));
  return {
    keys: seats.map(s => s.key),
    seats,
    ownSeats: builtin ? undefined : seats,
    name,
    colors,
    color: (id, fallback) => colors[id] ?? fallback,
    nodeColor: (nodeId) => {
      const key = povMeta.keyFromNodeId(nodeId);
      return key ? `var(${povMeta.meta[key].cssVar})` : 'var(--text-muted)';
    },
    nodeCamp: (nodeId) => povMeta.keyFromNodeId(nodeId) ?? (nodeId.startsWith('cc-') ? 'situations' : ''),
    speakerLabel: (speaker, entryType) =>
      label(speaker) ?? roleSpeakerLabel(speaker, entryType) ?? (speaker === 'user' ? 'User' : speaker),
    panelSpeakerLabel: (speaker, entryType) =>
      roleSpeakerLabel(speaker, entryType) ?? (speaker === 'user' ? 'You' : speaker === 'document' ? 'Document' : name(speaker)),
    humanize: (text) => (builtin ? humanizeSpeakerIds(text) : text),
  };
}

export function useCampFacts(): CampFacts {
  const topic = useTopic();
  return useMemo(() => campFacts(topic), [topic]);
}
