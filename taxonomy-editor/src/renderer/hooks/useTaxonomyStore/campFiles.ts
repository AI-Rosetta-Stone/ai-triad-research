// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2a (PA t/1970#21): the two accessors beside the store. The store keeps its three named fields as STORAGE in phase 2 (one map is phase 8); nothing
// reads or writes a camp's file by a literal field name afterwards: it goes through `campFile` (one camp's file by key) or `campFiles` (every camp's file, in
// the context's order). A camp key the state has no field for is a thrown ActionableError, never an empty result.

import { ActionableError } from '@lib/debate/errors';
import type { TopicContext } from '@lib/topic/browser';
import type { PovTaxonomyFile } from '../../types/taxonomy';

/** The state's camp fields. Type-level storage (listed as such in the PR's before and after); phase 8 makes it one map. */
export interface CampFileState {
  accelerationist: PovTaxonomyFile | null;
  safetyist: PovTaxonomyFile | null;
  skeptic: PovTaxonomyFile | null;
}

export type CampFieldKey = keyof CampFileState;

const CAMP_FIELD_KEYS: readonly string[] = ['accelerationist', 'safetyist', 'skeptic'] satisfies readonly CampFieldKey[];

/** True when the state has a field for `key`. */
export function hasCampField(key: string): key is CampFieldKey {
  return CAMP_FIELD_KEYS.includes(key);
}

function missingField(key: string): ActionableError {
  return new ActionableError({
    goal: `Read or write the taxonomy file of camp '${key}' in the taxonomy store`,
    problem: `The store has no field for camp '${key}' (it holds ${CAMP_FIELD_KEYS.join(', ')} until phase 8 makes the camp state one map)`,
    location: 'src/renderer/hooks/useTaxonomyStore/campFiles.ts',
    nextSteps: [
      'Use a topic whose camp keys the store has fields for, or move the store to a keyed map (phase 8, t/1944).',
      'Do not return an empty file for an unknown camp: callers would treat the camp as loaded and empty.',
    ],
    code: 'taxonomy_store_no_camp_field',
  });
}

/** The taxonomy file of one camp, or null when it is not loaded yet. Throws for a key the state has no field for. */
export function campFile(state: object, key: string): PovTaxonomyFile | null {
  if (!hasCampField(key)) throw missingField(key);
  return (state as CampFileState)[key]; // t/2674 PR1: takes any store state (the camp fields are storage, not part of the store's type contract, so readers need no cast)
}

/** Every camp's file in the topic's camp order (a not-yet-loaded camp is null). Throws for a camp the state has no field for. */
export function campFiles(state: object, topic: TopicContext): Array<{ key: string; file: PovTaxonomyFile | null }> {
  return topic.camps.map(camp => ({ key: camp.key, file: campFile(state, camp.key) }));
}

/** A partial state patch `{ [key]: file }` for one camp, for the setters that take a keyed object (splitForState). Throws for a key the state has no field for. */
export function campPatch(key: string, file: PovTaxonomyFile | null): Partial<CampFileState> {
  if (!hasCampField(key)) throw missingField(key);
  return { [key]: file };
}

/** Throws for the FIRST camp of `topic` the state has no field for. Returns the topic's camps. Call it BEFORE the first bridge call of an action, so a later camp without a field cannot throw after the first file is already in the state. */
export function requireCampFields(topic: TopicContext): TopicContext['camps'] {
  for (const camp of topic.camps) if (!hasCampField(camp.key)) throw missingField(camp.key);
  return topic.camps;
}
