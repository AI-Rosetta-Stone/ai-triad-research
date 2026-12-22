// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2590 (PA p/475#116): the ONE composition of "may this signed-in caller read this topic", in a module the probeability test can import, so the test runs the SAME composition the three
// gates in server.ts run (HTTP early gate, route gate, WebSocket upgrade) instead of a copy. The rule itself is signedInCallerMayRead (routeTopicClasses.ts).

import { signedInCallerMayRead } from './routeTopicClasses.js';

export interface CallerGateDeps {
  registry: { readonly defaultId: string; has(id: string): boolean; forTopic(id: string): { anonymousReading: boolean; readers?: readonly string[] } };
  isAdminStableId: (stableId: string | undefined) => boolean;
  /** Read on every call: single-operator local mode is a process setting. */
  singleOperator: () => boolean;
}

export function createCallerMayReadTopic(deps: CallerGateDeps): (topicId: string, stableId: string | undefined) => boolean {
  return (topicId, stableId) => signedInCallerMayRead({
    topicId, defaultTopicId: deps.registry.defaultId, entry: deps.registry.has(topicId) ? deps.registry.forTopic(topicId) : undefined,
    stableId, isAdminStableId: deps.isAdminStableId, singleOperator: deps.singleOperator(),
  });
}
