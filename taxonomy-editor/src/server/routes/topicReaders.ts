// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 step B2: the two things a route converted to the request topic needs, in one place. The DEFAULT topic keeps reading through fileIO's process-wide backend, byte for
// byte as before; any OTHER topic reads through ITS OWN backend from the registry (ServerStorage's topic-aware readers, t/2172), so it never sees another topic's data and a
// failed read for it never touches the process-wide state (the data-root status /health reports). A handler asks `ctx.topic.forRequest()` ONCE and passes the context down
// (PA t/2170#47: never mixed with `current()`).

import type { ServerCtx } from './context.js';
import type { TopicReadScope } from '../storage/topicPackReaders.js';

export interface TopicReaders {
  /** True when `topic` is the site's default topic (the one fileIO's process-wide readers serve). */
  isDefault(topic: { id: string }): boolean;
  /** The read scope of a NON-default topic: its own backend and its loaded context. Throws (the registry's refusal) for an unknown topic. */
  scopeOf(topic: TopicReadScope['ctx']): Promise<TopicReadScope>;
}

export function topicReaders(ctx: ServerCtx): TopicReaders {
  return {
    isDefault: (topic) => topic.id === ctx.defaultTopicId,
    scopeOf: async (topic) => ({ backend: (await ctx.topicBackends.get(topic.id)).backend, ctx: topic }),
  };
}
