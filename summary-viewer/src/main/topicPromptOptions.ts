// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2788: the render options `load-prompt` passes to the platform's prompt renderer for the app's topic.
 *
 * The platform renderer (`lib/topic/promptRender.ts`, the TypeScript twin of PowerShell's `Expand-RSPromptTemplate`, t/2787) fills the topic's tokens —
 * `{{TOPIC_NAME}}`, `{{TOPIC_DOMAIN}}`, `{{CAMP_KEYS:...}}`, `{{SLOT:...}}` — from the topic context and the wording registry, so a platform token
 * never reaches a model unrendered. The registry is the platform's one builder (`renderRegistry()`, lib/topic — t/2966, t/2974): it carries every
 * field of each slot definition through — `promptInput` (an entry without it refuses every `{{SLOT:...}}` token, t/2744#9, t/2787#21), `ifAbsent`,
 * `neutralStyle`, `required` — so a field the platform adds reaches the renderer instead of being dropped by a hand-written copy (t/2744#11).
 *
 * PURE: no I/O, no module state. The caller owns the topic context (main.ts passes BUILTIN_AI_CONTEXT at the app's edge).
 */

import { renderRegistry, type TopicContext } from '../../../lib/topic/index.js';
import type { RenderContext, RenderRegistryEntry } from '../../../lib/topic/promptRender.js';

/** The options `load-prompt` needs: the topic's render context and a mutable registry the caller may refine (t/2788 tests mark a slot required). */
export type TopicPromptRenderOptions = { context: RenderContext; registry: Record<string, RenderRegistryEntry> };

/** The render options for one topic: its name, domain phrase, camps and wording slots, and the platform's slot registry. */
export function topicPromptRenderOptions(topic: TopicContext): TopicPromptRenderOptions {
  // The platform's one builder, not a copy: whatever fields the slot definitions carry (today: kind, ifAbsent, promptInput, neutralStyle,
  // required, …) reach the renderer; a field the platform adds never gets dropped here (t/2974, ruling t/2744#11).
  const registry = renderRegistry();
  return {
    context: {
      name: topic.name,
      domainPhrase: topic.domainPhrase,
      camps: topic.camps.map((c) => ({ key: c.key, label: c.label, prefix: c.prefix, description: c.description })),
      wording: topic.wordingSlots,
    },
    registry,
  };
}