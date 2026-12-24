// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3126: on a topic with other camps, the debate store's speaker lists and taxonomy readers use that topic's seats and no AI value.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { bindDocumentTopic, resetDocumentTopicForTests } from '../../../topic/documentTopic';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { formatDebaterEdgeContext, formatEdgeContext, getNodeLabelForFactCheck } from '../shared/taxonomyContext';
import { shuffledAiPovers } from '../shared/createDebateSteps';
import { latchUnobservedHistory } from '../shared/failoverTracking';
import { resolveOpeningOrder, resolveLoopCaps } from '../slices/clarificationSliceHelpers';
import { selectRespondingPovers } from '../slices/debateLoopTurn';
import { unreferencedNodeLines } from '../slices/synthesisHelpers';

vi.mock('@bridge', () => ({ api: {}, isElectronMode: () => true, setActiveDebateId: vi.fn() }));

const SEATS = ['builder', 'steward', 'witness'];
const PREFIXES = ['bld', 'stw', 'wit'];

function otherTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Array<{ key: string; label: string; prefix: string; taxonomyFile: string }> };
  manifest.id = 'tidal-power';
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: SEATS[i], label: SEATS[i][0].toUpperCase() + SEATS[i].slice(1), prefix: PREFIXES[i], taxonomyFile: `${SEATS[i]}.json` }));
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

const node = (prefix: string) => ({ id: `${prefix}-beliefs-001`, label: `${prefix} node`, description: 'd', category: 'Beliefs' });
const debate = (over: Record<string, unknown> = {}) => ({ active_povers: SEATS, transcript: [], ...over }) as never;

describe('debate store on another topic (t/3126)', () => {
  const before = useTaxonomyStore.getState();

  beforeEach(() => {
    resetDocumentTopicForTests();
    bindDocumentTopic(otherTopic());
    useTaxonomyStore.setState({
      campKeys: SEATS,
      ...Object.fromEntries(SEATS.map((key, i) => [key, { nodes: [node(PREFIXES[i])] }])),
      situations: { nodes: [{ id: 'sit-001', label: 'a situation', description: 'd' }] },
      edgesFile: { edges: [{ source: 'bld-beliefs-001', target: 'stw-beliefs-001', type: 'CONTRADICTS', status: 'approved', confidence: 0.9, rationale: 'r' }] },
    } as never);
  });
  afterEach(() => { useTaxonomyStore.setState(before, true); resetDocumentTopicForTests(); });

  it('orders, filters and counts speakers by the topic\'s seats', () => {
    expect([...shuffledAiPovers(SEATS as never)].sort()).toEqual(SEATS);
    expect(resolveOpeningOrder([], debate())).toEqual(SEATS);
    expect(selectRespondingPovers(debate(), [])).toEqual(SEATS);
    expect(resolveLoopCaps(12, undefined, debate()).speakers).toBe(3);
    expect(latchUnobservedHistory({ transcript: [{ speaker: 'builder' }] } as never)).toMatchObject({ failover_untracked: true });
  });

  it('reads node lists, edges and labels by the topic\'s camps and prefixes', () => {
    expect(unreferencedNodeLines([])).toEqual(['[bld-beliefs-001] bld node', '[stw-beliefs-001] stw node', '[wit-beliefs-001] wit node', '[sit-001] a situation']);
    expect(formatEdgeContext(['Builder', 'Steward'])).toContain('bld-beliefs-001 CONTRADICTS stw-beliefs-001');
    expect(formatDebaterEdgeContext('builder')).toContain('stw-beliefs-001');
    expect(getNodeLabelForFactCheck('wit-beliefs-001')).toBe('wit node');
  });

  it('knows no AI seat: an AI name or key selects nothing', () => {
    expect(formatEdgeContext(['Accelerationist', 'Prometheus'])).toBe('');
    expect(formatDebaterEdgeContext('accelerationist')).toBe('');
    expect(getNodeLabelForFactCheck('acc-beliefs-001')).toBe('acc-beliefs-001');
  });
});
