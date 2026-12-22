// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (TL ruling p/374#401 on t/2763): the Why-tab hooks read the document topic with useTopic(). On pack-b (orchard-trade: grower, broker,
// critic) the sub-tabs are the pack's camps with its labels, a camp's nodes get their BDI category from its prefix, and a speaker the topic
// does not have is not a sub-tab; on the AI topic the camps and their order are as before.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { TranscriptEntry } from '@lib/debate/types';
import { createTopicContext, parseTopicManifest } from '@lib/topic/browser';
import { topicWrapper } from '../../topic/testing';

vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: () => Promise.resolve(null) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const { useWhyCamps, resetWhyLookup, hasCampRefs } = await import('./whyGrounding');

const packDir = resolve(__dirname, '../../../../../lib/topic/__fixtures__/two-pack/pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(resolve(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const stmt = (id: string, speaker: string, nodeIds: string[]): TranscriptEntry =>
  ({ id, timestamp: 't', type: 'statement', speaker, content: 'text', taxonomy_refs: nodeIds.map(node_id => ({ node_id, relevance: 'why' })) }) as unknown as TranscriptEntry;

beforeEach(() => resetWhyLookup());

describe('the Why-tab hooks take the document topic (t/2778)', () => {
  it('orchard-trade: the pack camps with their labels, BDI categories from the pack prefixes, and no tab for another speaker', async () => {
    const transcript = [stmt('e1', 'grower', ['grw-beliefs-001', 'brk-desires-002']), stmt('e2', 'critic', ['crt-intentions-003']), stmt('e3', 'skeptic', ['skp-beliefs-009'])];
    const { result } = renderHook(() => useWhyCamps(transcript), { wrapper: topicWrapper(orchard) });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const state = result.current as Extract<typeof result.current, { status: 'ready' }>;
    expect(state.camps.map(c => [c.camp, c.nodes.map(n => [n.id, n.category])])).toEqual([
      [{ id: 'grower', label: 'Grower' }, [['grw-beliefs-001', 'beliefs'], ['brk-desires-002', 'desires']]],
      [{ id: 'critic', label: 'Critic' }, [['crt-intentions-003', 'intentions']]],
    ]);
    expect(state.total).toBe(3);
  });

  it('orchard-trade: a debate whose only refs come from a speaker the topic does not have shows no tab', () => {
    const { result } = renderHook(() => useWhyCamps([stmt('e1', 'skeptic', ['skp-beliefs-009'])]), { wrapper: topicWrapper(orchard) });
    expect(result.current.status).toBe('hidden');
  });

  it('the AI topic: the AI camps, in their order, with their labels', async () => {
    const transcript = [stmt('e1', 'skeptic', ['skp-beliefs-009']), stmt('e2', 'accelerationist', ['acc-desires-001'])];
    const { result } = renderHook(() => useWhyCamps(transcript), { wrapper: topicWrapper() });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const state = result.current as Extract<typeof result.current, { status: 'ready' }>;
    expect(state.camps.map(c => [c.camp, c.nodes.map(n => n.category)])).toEqual([
      [{ id: 'accelerationist', label: 'Accelerationist' }, ['desires']],
      [{ id: 'skeptic', label: 'Skeptic' }, ['beliefs']],
    ]);
  });

  it('hasCampRefs keeps its one-argument form (the AI camps) and takes a camp list', () => {
    const t = [stmt('e1', 'grower', ['grw-beliefs-001'])];
    expect(hasCampRefs(t)).toBe(false);
    expect(hasCampRefs(t, ['grower'])).toBe(true);
  });
});
