// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S3: the one camp check the routes share. A request's camp key is valid when the TOPIC CONTEXT declares it (for the built-in AI pack:
// accelerationist, safetyist, skeptic, the three sets this replaces in routes/attribution.ts, routes/relevantNodes.ts and organizations.ts). The context is
// a REQUIRED argument, resolved once per request by the caller (ctx.topic.current()); nothing here reads topic.json.

import type { TopicContext } from '../../../lib/topic/context.js';

/** True for a string that is one of the topic's camp keys. Own-key safe: 'constructor' and '__proto__' are not camps. */
export function isCampKey(topic: TopicContext, value: unknown): value is string {
  return typeof value === 'string' && topic.campByKey(value) !== undefined;
}
