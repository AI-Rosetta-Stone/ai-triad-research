// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2a item 4: the dump's `taxonomy.loaded` counts are keyed by the document topic's camps (plus `situations`). For the built-in topic the keys and values are exactly what
// the three named fields produced before. A camp the store has no field for loses the camp counts (one WARN), never the rest of the dump context, and is never counted as zero.
import { describe, it, expect, afterEach, vi } from 'vitest';

const record = vi.hoisted(() => vi.fn());
vi.mock('@lib/flight-recorder/index', async (orig) => ({ ...(await orig<typeof import('@lib/flight-recorder/index')>()), getGlobalRecorder: () => ({ record }) }));
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { bindDocumentTopic, resetDocumentTopicForTests } from '../topic/documentTopic';
import { buildLoadedTaxonomyContext } from './flightRecorderInit';

const nodes = (n: number) => ({ nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}` })) });
const state = { accelerationist: nodes(3), safetyist: nodes(2), skeptic: null, situations: nodes(5) };

afterEach(() => resetDocumentTopicForTests());

describe('buildLoadedTaxonomyContext (t/1970 S2a item 4)', () => {
  it('the built-in topic: the same four keys and counts as before, an unloaded camp counts 0', () => {
    expect(buildLoadedTaxonomyContext(state)).toEqual({ accelerationist: 3, safetyist: 2, skeptic: 0, situations: 5 });
  });

  it('a topic with two camps in another order counts those camps in that order, then situations', () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'two-camp' };
    manifest.camps = ['safetyist', 'accelerationist'].map(k => manifest.camps.find(c => c.key === k)!);
    resetDocumentTopicForTests();
    bindDocumentTopic(createTopicContext(manifest, { packRoot: '<test>' }));
    const out = buildLoadedTaxonomyContext(state);
    expect(Object.keys(out)).toEqual(['safetyist', 'accelerationist', 'situations']);
    expect(out).toEqual({ safetyist: 2, accelerationist: 3, situations: 5 });
  });

  it('a topic with a camp the store has no field for: only the camp counts are lost (situations still counted) and one WARN is recorded', () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'odd-camp' };
    manifest.camps = [{ ...manifest.camps[0], key: 'fourth_camp' }];
    resetDocumentTopicForTests();
    bindDocumentTopic(createTopicContext(manifest, { packRoot: '<test>' }));
    record.mockClear();
    const out = buildLoadedTaxonomyContext(state);
    expect(out).toMatchObject({ situations: 5 });
    expect(String(out.error)).toContain('camp counts unavailable');
    expect(Object.keys(out).filter(k => k !== 'situations' && k !== 'error')).toEqual([]);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'flight-recorder' }));
  });

  it('an unbound topic is the same: situations counted, one WARN, no throw', () => {
    resetDocumentTopicForTests();
    record.mockClear();
    const out = buildLoadedTaxonomyContext(state);
    expect(out).toMatchObject({ situations: 5 });
    expect(String(out.error)).toContain('camp counts unavailable');
    expect(record).toHaveBeenCalledTimes(1);
  });
});
