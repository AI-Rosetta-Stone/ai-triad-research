// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { bindDocumentTopic, documentTopic, resetDocumentTopicForTests } from '../../../topic/documentTopic';
import { campFile, campPatch } from '../campFiles';
import { createTaxonomyDataSlice } from './taxonomyDataSlice';

type S = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function makeSlice(): S {
  const s: S = {};
  const set = (u: unknown) => { Object.assign(s, typeof u === 'function' ? (u as (x: S) => S)(s) : u); };
  Object.assign(s, createTaxonomyDataSlice(set as never, (() => s) as never, {} as never) as unknown as S);
  return s;
}

function bindCampKey(key: string, prefix = 'mys'): void {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: `topic-${prefix}` };
  manifest.camps = [{ ...manifest.camps[0], key, prefix, taxonomyFile: `${prefix}.json` }];
  bindDocumentTopic(createTopicContext(manifest, { packRoot: '<test>' }));
}

beforeEach(() => resetDocumentTopicForTests());
afterEach(() => resetDocumentTopicForTests());

describe('setCampKeys guards the store before any camp write (t/2674)', () => {
  it.each([
    ['situations', 'a data field'],
    ['save', 'an action'],
    ['constructor', 'an inherited member'],
  ])('refuses camp key %s (%s) without writing anything', (key) => {
    bindCampKey(key, key === 'constructor' ? 'con' : key === 'save' ? 'sav' : 'col');
    const slice = makeSlice();
    expect(() => slice.setCampKeys(documentTopic().campKeys)).toThrowError(expect.objectContaining({ code: 'taxonomy_store_camp_key_collision' }));
    expect(slice.campKeys).toEqual([]);
  });

  it('sets valid keys, reads an unloaded camp as null, and refuses a topic mismatch', () => {
    bindCampKey('mystery');
    const slice = makeSlice();
    slice.setCampKeys(documentTopic().campKeys);
    expect(slice.campKeys).toEqual(['mystery']);
    expect(campFile(slice, 'mystery')).toBeNull();
    let unknown: unknown;
    try { campFile(slice, 'accelerationist'); } catch (err) { unknown = err; }
    expect(unknown).toMatchObject({ code: 'taxonomy_store_no_camp_field' });
    expect(() => slice.setCampKeys(['other'])).toThrowError(expect.objectContaining({ code: 'taxonomy_store_topic_mismatch' }));
    const file = { pov: 'mystery', nodes: [] };
    expect(campPatch('mystery', file as never)).toEqual({ mystery: file });
  });
});
