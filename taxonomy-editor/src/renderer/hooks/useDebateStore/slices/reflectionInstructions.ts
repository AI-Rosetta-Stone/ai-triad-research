// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The old/new reflection instructions (t/3567): what each adds to the prompt's nodes, and how a
// `scoped` reply is turned back into the shape the rest of the reflection flow reads.

import { readReflectionChange, reflectionEditKind, reflectionNodeHistory, type ReflectionChangeFields } from '@lib/debate/reflectionChange';
import type { ReflectionInstructions, ReflectionNodeHistory } from '@lib/debate/prompts/reflectionScoped';
import type { PovNode } from '@lib/debate/taxonomyTypes';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

/** The extra fields each prompt node carries. The classic instructions add none. */
export function nodeHistoryFor(
  instructions: ReflectionInstructions, sessions: readonly { id: string; title?: string }[],
): (node: PovNode) => ReflectionNodeHistory {
  if (instructions === 'classic') return () => ({});
  const titles = new Map(sessions.map(s => [s.id, s.title]));
  const now = new Date();
  return node => reflectionNodeHistory(node, now, id => titles.get(id));
}

const KNOWN_EDIT_TYPES = new Set(['add', 'revise', 'qualify', 'deprecate']);

interface RawChangeEdit {
  disposition?: string;
  edit_type?: string;
  node_id?: string | null;
  change_kind?: unknown;
  strength?: unknown;
  strength_reason?: unknown;
  scope_changes?: unknown;
  /** The change fields as read; unreadable values are absent. */
  change?: ReflectionChangeFields;
}

/**
 * Read each raw edit's change fields once, and give an edit that states only `change_kind` the
 * `disposition` and `edit_type` the flow reads. Must run BEFORE the no-op filter and the mapping,
 * both of which read `disposition`. Changes the objects in place.
 */
export function applyReflectionChangeFields<T extends RawChangeEdit>(rawEdits: T[], pover: string): T[] {
  for (const raw of rawEdits) {
    // t/3826: a model may write `QUALIFY` or `Deprecate`; everything after this compares lower case.
    if (typeof raw.edit_type === 'string') raw.edit_type = raw.edit_type.trim().toLowerCase();
    if (typeof raw.disposition === 'string') raw.disposition = raw.disposition.trim().toLowerCase();
    // t/3829: a word such as `refine` on an existing idea would otherwise skip the tag check.
    if (raw.node_id && raw.edit_type && !KNOWN_EDIT_TYPES.has(raw.edit_type)) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'reflection-edit', level: 'warn',
        message: `Unknown edit_type "${String(raw.edit_type).slice(0, 24)}" on ${raw.node_id}; reading it as revise`,
      });
      raw.edit_type = 'revise';
    }
    raw.change = readReflectionChange(raw, `${pover} ${raw.node_id || 'new node'}`);
    if (!raw.change.change_kind || raw.disposition || raw.edit_type) continue;
    const kind = reflectionEditKind(raw.change.change_kind);
    raw.disposition = kind.disposition;
    if (kind.edit_type) raw.edit_type = kind.edit_type;
  }
  return rawEdits;
}
