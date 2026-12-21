// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2674 PR2: the store's camp files are top-level entries keyed by the document topic's camp keys. `campKeys` starts empty and is set by
// one guarded action after the entry point binds the topic; before that action, the accessors fall back to the bound topic. A known camp
// with no file yet reads as null. A key outside the topic throws an ActionableError, never an empty fallback file.

import { ActionableError } from '@lib/debate/errors';
import type { TopicContext } from '@lib/topic/browser';
import { documentTopic } from '../../topic/documentTopic';
import type { PovTaxonomyFile } from '../../types/taxonomy';

/** The smallest state shape the accessors need: the store's own camp keys. The camp files are its other top-level entries. */
export type CampFileState = { readonly campKeys: readonly string[] };

/** The store's initialized keys, or the bound topic's keys before initialization. */
export function campKeysOf(state: CampFileState): readonly string[] {
  return state.campKeys?.length > 0 ? state.campKeys : documentTopic().campKeys;
}

/** True when `key` is a camp of the initialized store (or of the bound topic before initialization). */
export function hasCampField(state: CampFileState, key: string): boolean {
  return campKeysOf(state).includes(key);
}

function missingField(state: CampFileState, key: string): ActionableError {
  return new ActionableError({
    goal: `Read or write the taxonomy file of camp '${key}' in the taxonomy store`,
    problem: `Camp '${key}' is not a camp of the store's topic (camps: ${campKeysOf(state).join(', ') || 'not set'})`,
    location: 'src/renderer/hooks/useTaxonomyStore/campFiles.ts',
    nextSteps: [
      'Call setCampKeys with the bound document topic\'s camp keys before loading or editing the store.',
      'Do not return an empty file for an unknown camp: callers would treat the camp as loaded and empty.',
    ],
    code: 'taxonomy_store_no_camp_field',
  });
}

/** One camp's file, or null when the camp has not loaded yet. Throws for a key outside the store's topic. */
export function campFile(state: CampFileState, key: string): PovTaxonomyFile | null {
  if (!hasCampField(state, key)) throw missingField(state, key);
  return ((state as Record<string, unknown>)[key] ?? null) as PovTaxonomyFile | null;
}

/** Every camp's file in the passed topic's declared order (a not-yet-loaded camp is null). */
export function campFiles(state: CampFileState, topic: TopicContext): Array<{ key: string; file: PovTaxonomyFile | null }> {
  return topic.camps.map(camp => ({ key: camp.key, file: campFile(state, camp.key) }));
}

/** A one-camp top-level patch, safe under Zustand's one-level merge. Throws for a key outside the bound topic. */
export function campPatch(key: string, file: PovTaxonomyFile | null): Record<string, PovTaxonomyFile | null> {
  if (!documentTopic().campKeys.includes(key)) throw missingField({ campKeys: [] }, key);
  return { [key]: file };
}

/** Refuse a topic whose camps do not match the initialized store, before the first bridge call. */
export function requireCampFields(state: CampFileState, topic: TopicContext): TopicContext['camps'] {
  for (const camp of topic.camps) if (!hasCampField(state, camp.key)) throw missingField(state, camp.key);
  return topic.camps;
}
