// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2875 (ADR-0004 condition 6): where the DEFAULT topic's files are, taken from its MANIFEST instead of the legacy data config, so a pack that is not the AI pack can be a
 * site's default topic. The process-wide `fileIO` (the default topic's reader) asks this slot for the layout; a non-default topic never does (it reads through its own context).
 *
 * MODULE-LEVEL TOPIC STATE, allowed ONLY under the existing default-topic exception (t/1951#25: the default topic is still the process-wide topic; ADR-0004 rule 6 otherwise
 * forbids module-level topic state). The slot is NOT set once at boot: the topic context resolver hands it the default topic's context on EVERY successful
 * `forTopic(defaultId)` (the manifest is re-read every 60 s, set-root can move the data root on a local site, and the manifest may be unreadable at boot).
 *
 * Three states:
 *   - never required (desktop, tests, no registry): `defaultTopicLayout()` is null and fileIO resolves exactly as before, from the legacy data config;
 *   - required (`requireDefaultTopicLayout()`: a server with a registry) and no context yet: a read is REFUSED (503 `default_topic_layout_unset`), never answered from the
 *     legacy config (the Tech Lead's condition 3: a site must not serve the AI paths for a pack that has not been read);
 *   - required and set: the layout of the latest context.
 *
 * Only the layout (relative names) is used. The ROOT stays the live `getDataRoot()` (set-root), so a context resolved for an older root never decides where to read.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import type { TopicContext } from '../../../../lib/topic/context.js';

export const DEFAULT_TOPIC_LAYOUT_UNSET = 'default_topic_layout_unset';

let required = false;
let latest: TopicContext | null = null;

/** Boot (server.ts, a server with a registry): from now on a default-topic read with no context is refused instead of answered from the legacy config. */
export function requireDefaultTopicLayout(): void { required = true; }

/** The resolver's hand-off: called with the default topic's context on every successful `forTopic(defaultId)`. */
export function setDefaultTopicLayout(ctx: TopicContext): void { latest = ctx; }

/** The default topic's context, or null when the legacy resolution applies. Throws a 503 ActionableError when a context is required and none has been set. */
export function defaultTopicLayout(): TopicContext | null {
  if (latest !== null) return latest;
  if (!required) return null;
  throw new ActionableError({
    goal: 'Find the default topic\'s files', problem: 'the default topic\'s manifest has not been read yet', location: 'server/storage/defaultTopicLayout.ts',
    nextSteps: ['Retry in a moment; the topic context is read at start-up and on the first request'], code: DEFAULT_TOPIC_LAYOUT_UNSET, httpStatus: 503,
  });
}

/** Test hook: back to the never-required state. */
export function resetDefaultTopicLayoutForTests(): void { required = false; latest = null; }
