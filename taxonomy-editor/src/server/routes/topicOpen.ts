// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2793: is a topic OPEN to readers who are not signed in? The default topic is; another topic is when its site entry says `anonymousReading` (default false). The ONE test, used by GET /api/topic
// (its Cache-Control) and GET /api/config/client (its `open` flag), so the two never disagree. It answers a boolean and never carries `readers` or any other field of the entry.

import type { ServerCtx } from './context.js';

export function topicIsOpen(ctx: Pick<ServerCtx, 'defaultTopicId' | 'topic'>, topicId: string): boolean {
  return topicId === ctx.defaultTopicId || (ctx.topic.registry.has(topicId) && ctx.topic.registry.forTopic(topicId).anonymousReading === true);
}
