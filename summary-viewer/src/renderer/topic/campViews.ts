// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1972: the camp-dependent choices the panes make, as pure functions of a TopicContext so a test can swap the context
// (this app's tests run without a DOM, so the components themselves are not rendered).

import type { TopicContext } from '@lib/topic/browser';

/** The short label of a pov in tight places: the camp's shortLabel, 'CC' for situations, else its first three letters. */
export function povLabel(topic: TopicContext, pov: string): string {
  const camp = topic.campByKey(pov);
  if (camp) return camp.shortLabel;
  if (pov === 'situations') return 'CC';
  return pov.slice(0, 3);
}

/** The povs shown expanded when the key points pane opens: every camp. */
export function initialExpandedPovs(topic: TopicContext): Set<string> {
  return new Set(topic.campKeys);
}

/** An empty bucket per camp, in declared order. */
export function emptyPovGroups<T>(topic: TopicContext): Record<string, T[]> {
  return Object.fromEntries(topic.campKeys.map(k => [k, [] as T[]]));
}

/** The order the unmapped concepts are grouped in: the camps, then the cross-cutting situations. */
export function unmappedPovOrder(topic: TopicContext): string[] {
  return [...topic.campKeys, 'situations'];
}
