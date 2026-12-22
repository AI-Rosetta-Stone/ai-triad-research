// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2713: under a topic whose camps carry other keys and prefixes (the orchard-trade fixture shape), the Taxonomy view opens: the
// /taxonomy/<prefix> route matches the topic's own prefixes, the rail and Home build the topic's first camp, and the AI topic is unchanged.

import { describe, it, expect, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicContext, type TopicManifest } from '@lib/topic/browser';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { restorePath } from '../navigation/restore';
import { collectionPathOf } from '../navigation/activateTool';
import { clearToolMemory } from '../navigation/toolMemory';
import { TAXONOMY_ROUTE } from './appRoutes';

const RENAMES: Array<[key: string, prefix: string]> = [['grower', 'grw'], ['broker', 'brk'], ['critic', 'crt']];

/** The built-in manifest with its three camps renamed: other keys, other prefixes. */
function orchard(): TopicContext {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'orchard-trade' };
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: RENAMES[i][0], prefix: RENAMES[i][1] })) as TopicManifest['camps'];
  return createTopicContext(manifest, { packRoot: '<test>' });
}

describe('the Taxonomy route under a topic with other camp keys (t/2713)', () => {
  beforeEach(() => {
    clearToolMemory();
    useTaxonomyStore.getState().setActiveTab('rosetta-stone');
  });

  it("matches the topic's camp prefixes and its situations prefix, and nothing else", () => {
    const topic = orchard();
    expect(TAXONOMY_ROUTE.match('/taxonomy/grw', topic)).toEqual({ pov: 'grw' });
    expect(TAXONOMY_ROUTE.match('/taxonomy/crt/', topic)).toEqual({ pov: 'crt' });
    expect(TAXONOMY_ROUTE.match('/taxonomy/sit', topic)).toEqual({ pov: 'sit' });
    expect(TAXONOMY_ROUTE.match('/taxonomy/acc', topic)).toBeNull();
    expect(TAXONOMY_ROUTE.match('/taxonomy/xyz', topic)).toBeNull();
    expect(TAXONOMY_ROUTE.match('/taxonomy/acc', BUILTIN_AI_CONTEXT)).toEqual({ pov: 'acc' });
    expect(TAXONOMY_ROUTE.match('/taxonomy/grw', BUILTIN_AI_CONTEXT)).toBeNull();
    expect(TAXONOMY_ROUTE.match('/taxonomy/acc')).toBeNull(); // no topic, no camp prefix
  });

  it('restoring /taxonomy/<prefix> opens that camp tab of the topic', () => {
    restorePath(orchard(), '/taxonomy/brk');
    expect(useTaxonomyStore.getState().activeTab).toBe('broker');
  });

  it('a prefix the topic lacks leaves the tab alone, and the AI topic still opens its own', () => {
    restorePath(orchard(), '/taxonomy/acc'); // no route: the landing page, as an unknown address always is
    expect(useTaxonomyStore.getState().activeTab).toBe('rosetta-stone');
    restorePath(BUILTIN_AI_CONTEXT, '/taxonomy/skp');
    expect(useTaxonomyStore.getState().activeTab).toBe('skeptic');
  });

  it("the rail's Taxonomy entry is the topic's first camp", () => {
    expect(collectionPathOf(orchard(), 'taxonomy')).toBe('/taxonomy/grw');
    expect(collectionPathOf(orchard(), 'taxonomy', '/taxonomy/crt?node=x')).toBe('/taxonomy/crt');
    expect(collectionPathOf(orchard(), 'taxonomy', '/taxonomy/acc')).toBe('/taxonomy/grw');
    expect(collectionPathOf(BUILTIN_AI_CONTEXT, 'taxonomy')).toBe('/taxonomy/acc');
  });
});
