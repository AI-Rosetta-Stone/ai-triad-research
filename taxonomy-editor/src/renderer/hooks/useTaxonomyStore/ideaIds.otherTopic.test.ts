// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3320: on a topic other than AI, the real store actions add, re-categorise and move an idea with that topic's ids, a reflection
// edit goes through, the camp file passes the save check, and a refusal is said out loud. The AI ids are unchanged.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));
vi.mock('@bridge', () => ({
  api: new Proxy({}, { get: (target: Record<string, unknown>, key: string) => (target[key] ??= vi.fn().mockResolvedValue(null)) }),
  isElectronMode: () => true,
}));

import { useTaxonomyStore } from '../useTaxonomyStore';
import { useDebateStore } from '../useDebateStore';
import { bindDocumentTopic, resetDocumentTopicForTests } from '../../topic/documentTopic';
import { povTaxonomyFileSchemaFor, situationsFileSchemaFor } from '../../utils/validation';
import { campFile } from './campFiles';

const CAMPS = [['builder', 'bld'], ['steward', 'stw'], ['witness', 'wit']] as const;

function tidalTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Array<Record<string, unknown>> };
  manifest.id = 'tidal-power';
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: CAMPS[i]![0], label: CAMPS[i]![0], prefix: CAMPS[i]![1], taxonomyFile: `${CAMPS[i]![0]}.json`, nodePrefix: `${CAMPS[i]![1]}-`, cssVar: `--color-${CAMPS[i]![1]}` }));
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

const campFileOf = (key: string, nodes: unknown[]) => ({ _schema_version: '1.0.0', _doc: 'test', pov: key, color_hex: '#000000', last_modified: '2026-01-01', nodes });
const node = (id: string) => ({ id, category: 'Beliefs', label: 'L', description: 'D', parent_id: null, children: [], situation_refs: [] });
const nodesOf = (key: string) => campFile(useTaxonomyStore.getState(), key)!.nodes;

describe('ideas on another topic (t/3320)', () => {
  beforeEach(() => {
    resetDocumentTopicForTests();
    const topic = tidalTopic();
    bindDocumentTopic(topic);
    useTaxonomyStore.setState({
      campKeys: [...topic.campKeys],
      builder: campFileOf('builder', [node('bld-beliefs-001')]),
      steward: campFileOf('steward', []),
      witness: campFileOf('witness', []),
      saveError: null,
      dirty: new Set(),
    } as never);
  });
  afterEach(() => resetDocumentTopicForTests());

  it('adds an idea with the camp\'s prefix, and the camp file passes the save check', () => {
    const id = useTaxonomyStore.getState().createPovNode('builder' as never, 'Beliefs');
    expect(id).toBe('bld-beliefs-002');
    useTaxonomyStore.getState().updatePovNode('builder' as never, id, { label: 'New', description: 'New', category: 'Beliefs' });
    expect(nodesOf('builder').find(n => n.id === id)!.label).toBe('New');
    const result = povTaxonomyFileSchemaFor(tidalTopic()).safeParse(campFile(useTaxonomyStore.getState(), 'builder'));
    expect(result.error?.issues).toBeUndefined();
  });

  it('changes an idea\'s category and moves it to another camp', () => {
    const changed = useTaxonomyStore.getState().movePovNodeCategory('builder' as never, 'bld-beliefs-001', 'Desires');
    expect(changed).toBe('bld-desires-001');
    useTaxonomyStore.getState().movePovNode('builder' as never, changed!, 'steward' as never, 'Intentions');
    expect(nodesOf('steward').map(n => n.id)).toEqual(['stw-intentions-001']);
    expect(nodesOf('builder')).toEqual([]);
    expect(useTaxonomyStore.getState().saveError).toBeNull();
  });

  it('applies a reflection edit that adds an idea', async () => {
    useTaxonomyStore.setState({ loadAll: vi.fn().mockResolvedValue(undefined) } as never); // no disk to re-read after the save
    useDebateStore.setState({
      activeDebate: null, activeDebateId: null,
      reflections: [{ pover: 'builder', reflection_summary: 's', edits: [{ edit_type: 'add', category: 'Beliefs', proposed_label: 'Fish', proposed_description: 'A Belief within builder discourse.', rationale: 'r', confidence: 'high', status: 'pending', evidence_entries: [] }] }],
    } as never);
    await useDebateStore.getState().applyReflectionEdit('builder', 0, undefined, { allowUnsupportedEvidence: true });
    expect(useTaxonomyStore.getState().saveError).toBeNull();
    expect(nodesOf('builder').map(n => n.id)).toContain('bld-beliefs-002');
  });

  it('says so when an idea cannot be added', () => {
    const id = useTaxonomyStore.getState().createPovNode('builder' as never, 'Nonsense' as never);
    expect(id).toBe('');
    expect(useTaxonomyStore.getState().saveError).toBe('That idea couldn\u2019t be added.');
  });

  it('accepts a situation read by the topic\'s camps', () => {
    const situation = { id: 'sit-001', label: 'L', description: 'D', interpretations: { builder: 'a', steward: 'b', witness: 'c' } };
    const file = { _schema_version: '1.0.0', _doc: 'test', last_modified: '2026-01-01', nodes: [situation] };
    expect(situationsFileSchemaFor(tidalTopic()).safeParse(file).success).toBe(true);
    expect(situationsFileSchemaFor(BUILTIN_AI_CONTEXT).safeParse(file).success).toBe(false);
  });
});

describe('ideas on the AI topic (t/3320)', () => {
  it('keeps the AI ids', () => {
    useTaxonomyStore.setState({ campKeys: ['accelerationist', 'safetyist', 'skeptic'], accelerationist: campFileOf('accelerationist', []), safetyist: campFileOf('safetyist', []), skeptic: campFileOf('skeptic', []) } as never);
    expect(useTaxonomyStore.getState().createPovNode('skeptic', 'Desires')).toBe('skp-desires-001');
  });
});
