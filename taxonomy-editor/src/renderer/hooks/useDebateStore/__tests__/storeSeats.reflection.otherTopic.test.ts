// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3126 (TL t/3126#5): on a topic with other camps, the reflection reads that seat's nodes and the synthesis ranks them by its prefixes.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { POVER_INFO } from '@lib/debate/types';
import { mockApi, mockTaxonomyState, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { reflectionPrompt } from '../../../prompts/debate';
import { bindDocumentTopic, resetDocumentTopicForTests } from '../../../topic/documentTopic';
import { bindDocumentPersonas, resetDocumentPersonasForTests } from '../../../topic/personas';
import { rankByEngagement, resolveReferencedNodes } from '../slices/synthesisHelpers';

const SEATS = ['builder', 'steward', 'witness'];
const PREFIXES = ['bld', 'stw', 'wit'];

function otherTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Array<{ key: string; label: string; prefix: string; taxonomyFile: string }> };
  manifest.id = 'tidal-power';
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: SEATS[i], label: SEATS[i], prefix: PREFIXES[i], taxonomyFile: `${SEATS[i]}.json` }));
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

const node = (id: string) => ({ id, category: 'Beliefs', label: `L ${id}`, description: `D ${id}` });
const session = () => makeSession({
  phase: 'debate',
  active_povers: ['builder'],
  transcript: [{ id: 'e1', timestamp: 't', type: 'statement', speaker: 'builder', content: 'X', taxonomy_refs: [{ node_id: 'bld-beliefs-002' }], metadata: { injection_manifest: { povNodeIds: ['bld-beliefs-002'] } } }],
  argument_network: { nodes: [{ id: 'AN-1', text: 'c', speaker: 'builder', source_entry_id: 'e1', taxonomy_refs: ['bld-beliefs-002'], turn_number: 1, computed_strength: 0.6 }], edges: [] },
});

describe('reflection and synthesis on another topic (t/3126)', () => {
  const state = mockTaxonomyState as unknown as Record<string, unknown>;
  const before = { ...state };

  beforeEach(() => {
    resetDocumentTopicForTests();
    bindDocumentTopic(otherTopic());
    const persona = (key: string) => ({ ...POVER_INFO.accelerationist, label: key, pov: key });
    bindDocumentPersonas({ kind: 'topic', isBuiltin: false, campKeys: SEATS, answer: { personas: { defaults: Object.fromEntries(SEATS.map(k => [k, persona(k)])), variants: {} } } as never });
    state.campKeys = SEATS;
    state.builder = { nodes: [node('bld-beliefs-001'), node('bld-beliefs-002')] };
    state.steward = { nodes: [] };
    state.witness = { nodes: [] };
  });
  afterEach(() => {
    for (const key of Object.keys(state)) if (!(key in before)) delete state[key];
    Object.assign(state, before);
    resetDocumentPersonasForTests();
    resetDocumentTopicForTests();
  });

  it('reflects on the engaged node of the topic\'s own camp', async () => {
    useDebateStore.setState({ activeDebate: session() as never });
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ reflection_summary: 's', edits: [] }) });
    await useDebateStore.getState().requestReflections();
    const nodes = (reflectionPrompt as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)![5] as { id: string }[];
    expect(nodes.map(n => n.id)).toEqual(['bld-beliefs-002']);
  });

  it('ranks the engaged node first in the synthesis pass', () => {
    const refs = resolveReferencedNodes(new Set(['bld-beliefs-001', 'bld-beliefs-002']));
    rankByEngagement(refs, session() as never);
    expect(refs.map(r => r.id)).toEqual(['bld-beliefs-002', 'bld-beliefs-001']);
  });
});
