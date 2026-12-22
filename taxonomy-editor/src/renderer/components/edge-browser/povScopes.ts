// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2790, t/2651: the scope chips of the Search bar and the Find bar, one definition: the topic's camps (short label as the chip, full label as the title), then Situations and Conflicts.

import type { TopicContext } from '@lib/topic/browser';
import type { TabId } from '../../types/taxonomy';

export interface PovScope { id: TabId; label: string; title: string }

export function povScopesOf(topic: TopicContext): PovScope[] {
  return [
    ...topic.camps.map((camp) => ({ id: camp.key as TabId, label: camp.shortLabel, title: camp.label })),
    { id: 'situations', label: 'Situations', title: 'Situations' },
    { id: 'conflicts', label: 'Conflicts', title: 'Conflicts' },
  ];
}
