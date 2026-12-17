// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2538 (t/2491#2): the three optional title fields a chat summary carries. `title` stays the full topic; `short_title` is the AI (or human) short form, `title_provenance` says who wrote
 * it ('human-edited' is never overwritten) and `title_model` names the model. A field is copied only when it is a non-empty string, and left OUT otherwise, so the summary of a chat that
 * has none (every chat before the title work) is byte-for-byte what it was.
 */
export interface ChatTitleFields { short_title?: string; title_provenance?: string; title_model?: string }

export function chatTitleFields(chat: unknown): ChatTitleFields {
  const c = (chat ?? {}) as Record<string, unknown>;
  const out: ChatTitleFields = {};
  for (const k of ['short_title', 'title_provenance', 'title_model'] as const) {
    const v = c[k];
    if (typeof v === 'string' && v !== '') out[k] = v;
  }
  return out;
}
