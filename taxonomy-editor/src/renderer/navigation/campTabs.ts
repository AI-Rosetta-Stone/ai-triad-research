// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S1 (platform/topic separation, phase 2): the camp-prefix to tab table, read from the topic context instead of written out
// twice (routing/appRoutes.ts and navigation/activateTool.ts each held one). A leaf: it takes the context as a REQUIRED argument and
// holds no topic state (ADR-0004 rules 1 and 6). The route PATTERNS stay where they are (phase 3 changes the app's addresses).

import type { TopicContext } from '@lib/topic/browser';
import type { TabId } from '../types/taxonomy';

/** The situations layer's address prefix and tab. Both are platform-owned (a reserved prefix, not a camp), so they are not read from the context. */
const SITUATIONS_PREFIX = 'sit';
const SITUATIONS_TAB: TabId = 'situations';

/** The tab a /taxonomy/<prefix> address opens: a camp's tab is named by its key (a TabId for the camps the renderer has tabs for), or Situations; undefined when the prefix is neither. */
export function tabOfPrefix(topic: TopicContext, prefix: string): TabId | undefined {
  if (prefix === SITUATIONS_PREFIX) return SITUATIONS_TAB;
  const camp = topic.campByPrefix(prefix);
  return camp ? (camp.key as TabId) : undefined;
}

/** The tab of a prefix, or the default camp's tab for a prefix the topic does not have. */
export function tabOfPrefixOrDefault(topic: TopicContext, prefix: string): TabId {
  return tabOfPrefix(topic, prefix) ?? (topic.camps[0].key as TabId);
}

/** True when `tab` is the tab of one of the topic's camps (the perspective tabs, not Situations or a tool). */
export function isCampTab(topic: TopicContext, tab: string): boolean {
  return topic.campByKey(tab) !== undefined;
}

/** The tab a view falls back to when it has to show some camp: the first camp the topic declares. */
export function firstCampTab(topic: TopicContext): TabId {
  return topic.camps[0].key as TabId;
}

/** The camp a taxonomy path opens when it names none (or nothing is remembered): the first camp the topic declares. */
export function defaultCampPrefix(topic: TopicContext): string {
  return topic.camps[0].prefix;
}
