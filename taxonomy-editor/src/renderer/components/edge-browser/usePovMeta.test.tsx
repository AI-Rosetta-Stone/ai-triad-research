// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2651: the edge browser reads its camp labels, colours and node-id prefixes from the topic's context. Under a topic with other camps a node id is told apart by THAT topic's prefixes
// (the static AI table answered `undefined` for every orchard node), and the AI topic keeps its own.

import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { topicWrapper } from '../../topic/testing';
import { usePovMeta } from './usePovMeta';

function orchard() {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'orchard-trade' };
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: ['grower', 'broker', 'critic'][i], prefix: ['grw', 'brk', 'crt'][i], label: ['Grower', 'Broker', 'Critic'][i] })) as TopicManifest['camps'];
  // the renamed camps would fail the manifest's own compat/slot checks once Shared Lib's t/2741 lands: this test is about the lookup, so drop both
  for (const c of manifest.camps) delete (c as { slot?: string }).slot;
  delete (manifest as { compat?: unknown }).compat;
  return createTopicContext(manifest, { packRoot: '<test>' });
}

describe('usePovMeta (t/2651)', () => {
  it("under a topic with other camps: its camps and Situations, and a node id resolves by the topic's own prefixes", () => {
    const { result } = renderHook(() => usePovMeta(), { wrapper: topicWrapper(orchard()) });
    expect(Object.keys(result.current.meta)).toEqual(['grower', 'broker', 'critic', 'situations']);
    expect(result.current.meta.broker.label).toBe('Broker');
    expect(result.current.keyFromNodeId('brk-beliefs-001')).toBe('broker');
    expect(result.current.keyFromNodeId('grw-desires-002')).toBe('grower');
    expect(result.current.keyFromNodeId('sit-001')).toBe('situations');
    expect(result.current.keyFromNodeId('acc-beliefs-001')).toBeUndefined();
  });

  it('the AI topic keeps its three camps', () => {
    const { result } = renderHook(() => usePovMeta(), { wrapper: topicWrapper(BUILTIN_AI_CONTEXT) });
    expect(Object.keys(result.current.meta)).toEqual(['accelerationist', 'safetyist', 'skeptic', 'situations']);
    expect(result.current.keyFromNodeId('saf-beliefs-001')).toBe('safetyist');
  });
});
