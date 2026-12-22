// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2789: the tools the page's topic offers, from the client configuration, and whether that answer is in yet. A page under a /t/<id>/ address does not know what its topic
// offers until the config has loaded, so Home waits for it rather than drawing the AI Home for a moment. The default topic's own address (no prefix) and the desktop app
// have nothing to wait for.

import { useEffect, useReducer } from 'react';
import { getClientConfig, isClientConfigInitialized, onClientConfigRefresh } from '../lib/clientConfig';
import { pageTopic } from '../lib/siteAddress';

/** The tool ids that are reading: always offered, so they say nothing about whether a topic offers a tool. */
const READING_TOOL_IDS: readonly string[] = ['taxonomy', 'search', 'rosetta-stone'];

/** True for a topic that offers reading only: its `tools` is a list with no tool in it (reading ids named in it do not count as a tool). */
export function offersOnlyReading(tools: 'all' | readonly string[] | undefined): boolean {
  return tools !== undefined && tools !== 'all' && tools.every((id) => READING_TOOL_IDS.includes(id));
}

export function useOfferedTools(): { tools: 'all' | readonly string[] | undefined; ready: boolean } {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onClientConfigRefresh(rerender), []);
  const nothingToWaitFor = import.meta.env.VITE_TARGET !== 'web' || pageTopic() === null;
  return { tools: getClientConfig().topic?.tools, ready: nothingToWaitFor || isClientConfigInitialized() };
}
