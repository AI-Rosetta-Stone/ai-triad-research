// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2a (Quality p/57#1054, groups 1 and 2): the accessors' headline rule is "a camp the state has no field for is a thrown ActionableError, never an empty result", and
// `campFiles` keeps the TOPIC's camp order, not the state's.
import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { ActionableError } from '@lib/debate/errors';
import { campFile, campFiles, campPatch, type CampFileState } from './campFiles';
import type { PovTaxonomyFile } from '../../types/taxonomy';

const f = (pov: string): PovTaxonomyFile => ({ pov, nodes: [] } as unknown as PovTaxonomyFile);
const state: CampFileState = { campKeys: ['accelerationist', 'safetyist', 'skeptic'], accelerationist: f('accelerationist'), safetyist: f('safetyist'), skeptic: null };

describe('campFile and campPatch refuse an unknown camp (t/1970 S2a)', () => {
  it('campFile throws an ActionableError with the no-field code, never null', () => {
    let err: unknown;
    try { campFile(state, 'nope'); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ActionableError);
    expect((err as ActionableError).code).toBe('taxonomy_store_no_camp_field');
  });

  it('campPatch throws the same error, never a patch for a key the state lacks', () => {
    let err: unknown;
    try { campPatch('nope', f('nope')); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ActionableError);
    expect((err as ActionableError).code).toBe('taxonomy_store_no_camp_field');
  });

  it('a known camp returns its file (null when not loaded) and a one-key patch', () => {
    expect(campFile(state, 'safetyist')).toBe(state.safetyist);
    expect(campFile(state, 'skeptic')).toBeNull();
    expect(campPatch('skeptic', f('skeptic'))).toEqual({ skeptic: f('skeptic') });
  });
});

describe('campFiles follows the topic\'s camp order (t/1970 S2a)', () => {
  it('a topic listing skeptic, safetyist, accelerationist yields them in that order, each with its own file', () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.camps = ['skeptic', 'safetyist', 'accelerationist'].map(k => manifest.camps.find(c => c.key === k)!);
    const out = campFiles(state, createTopicContext(manifest, { packRoot: '<test>' }));
    expect(out.map(c => c.key)).toEqual(['skeptic', 'safetyist', 'accelerationist']);
    expect(out.map(c => c.file)).toEqual([null, state.safetyist, state.accelerationist]);
  });
});
