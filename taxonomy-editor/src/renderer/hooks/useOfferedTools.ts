// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2789: the tools the page's topic offers, from the client configuration, and whether that answer is in yet. A page under a /t/<id>/ address does not know what its topic
// offers until the config has loaded, so Home waits for it rather than drawing the AI Home for a moment. The default topic's own address (no prefix) and the desktop app
// have nothing to wait for.

import { useEffect, useReducer } from 'react';
import { getClientConfig, isClientConfigInitialized, onClientConfigRefresh } from '../lib/clientConfig';
import { pageTopic } from '../lib/siteAddress';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

/** The tool ids that are reading: always offered, so they say nothing about whether a topic offers a tool. */
const READING_TOOL_IDS: readonly string[] = ['taxonomy', 'search', 'rosetta-stone'];

/** True for a topic that offers reading only: its `tools` is a list with no tool in it (reading ids named in it do not count as a tool). */
export function offersOnlyReading(tools: 'all' | readonly string[] | undefined): boolean {
  return tools !== undefined && tools !== 'all' && tools.every((id) => READING_TOOL_IDS.includes(id));
}

let warnedUnknownTools = false;

/** True when a tools value offers the tool: every tool for `all` and for no list at all (the default topic, the desktop app), else only the ones named. Reading is not a tool id. */
export function offersTool(tools: 'all' | readonly string[] | undefined, toolId: string): boolean {
  return tools === undefined || tools === 'all' || tools.includes(toolId);
}

export function useOfferedTools(): { tools: 'all' | readonly string[] | undefined; ready: boolean } {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onClientConfigRefresh(rerender), []);
  const topicPage = import.meta.env.VITE_TARGET === 'web' && pageTopic() !== null;
  const ready = !topicPage || isClientConfigInitialized();
  const tools = getClientConfig().topic?.tools;
  // A page under a /t/<id>/ address whose config did not say what the topic offers (the fetch failed or timed out) FAILS CLOSED: it offers reading only, never the AI topic's Home
  // (t/2789, Quality on #8222). The default topic's own unprefixed address and the desktop app have no such wait and no such rule.
  if (topicPage && ready && tools === undefined) {
    if (!warnedUnknownTools) {
      warnedUnknownTools = true;
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic', level: 'warn', message: 'The client config did not say which tools this topic offers; the page offers reading only' });
    }
    return { tools: [], ready: true };
  }
  return { tools, ready };
}

/** Test hook. */
export function __resetUnknownToolsWarningForTests(): void { warnedUnknownTools = false; }

/** Whether this page's topic offers the tool (t/2791: the controls that create or edit are drawn only for a topic that offers `edit`). */
export function useTopicOffers(toolId: string): boolean {
  const { tools, ready } = useOfferedTools();
  return ready && offersTool(tools, toolId); // a topic page that has not heard from its config yet offers nothing: no flash of a create or edit control (Quality, #8226)
}

/**
 * True when this page is under a topic other than the default one (t/2814, Design t/2584#49 point 2): the links to this repository's AI-topic documents are not shown there.
 * Fails closed: on a /t/<id>/ page the answer is 'other topic' until the config says the page's topic IS the default, so no link flashes in while the config loads and none
 * shows if it never answers. The default topic's own address and the desktop app are never 'another topic'.
 */
export function useIsOtherTopic(): boolean {
  useOfferedTools(); // subscribes the caller to the config's arrival
  const topicPage = import.meta.env.VITE_TARGET === 'web' && pageTopic() !== null;
  if (!topicPage) return false;
  if (!isClientConfigInitialized()) return true;
  const topic = getClientConfig().topic;
  return topic === undefined || topic.isDefault === false;
}
