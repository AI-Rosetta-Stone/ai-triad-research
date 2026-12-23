// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2788: the render options `load-prompt` passes to the platform's prompt renderer for the app's topic.
 *
 * The platform renderer (`lib/topic/promptRender.ts`, the TypeScript twin of PowerShell's `Expand-RSPromptTemplate`, t/2787) fills the topic's tokens —
 * `{{TOPIC_NAME}}`, `{{TOPIC_DOMAIN}}`, `{{CAMP_KEYS:...}}`, `{{SLOT:...}}` — from the topic context and the wording registry, so a platform token
 * never reaches a model unrendered. The registry is built from the platform's wording registry (`WORDING_SLOTS`) and carries `promptInput` through:
 * an entry mapped down to kind/ifAbsent alone loses the mark that lets a template read the slot (t/2744#9, t/2787#21), and every `{{SLOT:...}}`
 * token is then refused as an unknown token.
 *
 * PURE: no I/O, no module state. The caller owns the topic context (main.ts passes BUILTIN_AI_CONTEXT at the app's edge).
 */

import { WORDING_SLOTS, type TopicContext } from '../../../lib/topic/index.js';
import type { RenderContext, RenderRegistryEntry } from '../../../lib/topic/promptRender.js';

/** The options `load-prompt` needs: the topic's render context and a mutable registry the caller may refine (t/2788 tests mark a slot required). */
export type TopicPromptRenderOptions = { context: RenderContext; registry: Record<string, RenderRegistryEntry> };

/** The render options for one topic: its name, domain phrase, camps and wording slots, and the platform's slot registry. */
export function topicPromptRenderOptions(topic: TopicContext): TopicPromptRenderOptions {
  const registry: Record<string, RenderRegistryEntry> = {};
  for (const slot of WORDING_SLOTS) {
    registry[slot.id] = { kind: slot.kind, ifAbsent: slot.ifAbsent, promptInput: slot.promptInput };
  }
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