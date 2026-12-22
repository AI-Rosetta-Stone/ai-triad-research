// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA t/2778#33, Q5 option 3): the synthesis top reads the document topic with useTopic(), so a debate of a non-AI topic
// (pack-b, orchard-trade: grower, broker, critic) keeps its debaters, with the pack's labels.

import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createTopicContext, parseTopicManifest } from '@lib/topic/browser';
import { topicWrapper } from '../../topic/testing';
import { useSynthesisTop } from './SynthesisTop';

const packDir = resolve(__dirname, '../../../../../lib/topic/__fixtures__/two-pack/pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(resolve(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

const debate = (active_povers: string[]) => ({
  id: 'd1', topic: { original: 'Tariffs?', final: 'Tariffs?' }, active_povers,
  transcript: [{ id: 'e1', type: 'concluding', speaker: 'system', content: 'done', taxonomy_refs: [], metadata: { synthesis: { areas_of_disagreement: [{ point: 'Do tariffs help?' }] } } }],
}) as unknown as Parameters<typeof useSynthesisTop>[0];

describe('useSynthesisTop camps from the document topic (t/2778)', () => {
  it('orchard-trade: the pack debaters are kept, with the pack labels', () => {
    const { result } = renderHook(() => useSynthesisTop(debate(['grower', 'critic'])), { wrapper: topicWrapper(orchard) });
    expect(result.current?.view.debaters).toEqual([{ id: 'grower', label: 'Grower' }, { id: 'critic', label: 'Critic' }]);
  });

  it('the AI topic: the AI debaters as before', () => {
    const { result } = renderHook(() => useSynthesisTop(debate(['safetyist', 'skeptic'])), { wrapper: topicWrapper() });
    expect(result.current?.view.debaters.map(d => d.id)).toEqual(['safetyist', 'skeptic']);
  });
});
