// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1882 (t/1576): pins for the operator-mutation survivors Quality found in debateReflectionSlice.ts on #6742
// (p/418#11): the provisional-weight branches, the node lookup before the enrichment dirty flag, the speaker label
// and commitments default in the reflection prompt, and the reviewer-tags fingerprint comparison.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mockApi, mockTaxonomyState, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { assignProvisionalWeight } from '../slices/debateReflectionSlice';
import { computeTreePriority } from '@lib/debate/desirePriority';
import { computeOperationality } from '@lib/debate/intentionOperationality';
import { formatArgumentNetworkContext, formatCommitments } from '../../../prompts/argumentNetwork';

const { mockRecord } = vi.hoisted(() => ({ mockRecord: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: mockRecord, setEventContext: vi.fn() }),
}));

type Rec = { message: string; level: string; data?: Record<string, unknown> };
const records = () => mockRecord.mock.calls.map(c => c[0] as Rec);
const tax = mockTaxonomyState as Record<string, any>;

beforeEach(() => {
  mockRecord.mockClear();
  tax.updatePovNode.mockClear();
  tax.save.mockClear();
  tax.saveError = null;
  tax.validationErrors = null;
  tax.createPovNode.mockReset().mockReturnValue('new-node-id');
  mockApi.generateText.mockReset().mockResolvedValue({ text: '{}' });
});
afterEach(() => {
  tax.accelerationist = { nodes: [] };
  tax.skeptic = { nodes: [] };
});

describe('assignProvisionalWeight (pins)', () => {
  const today = new Date().toISOString().slice(0, 10);
  beforeEach(() => {
    vi.mocked(computeTreePriority).mockClear();
    vi.mocked(computeOperationality).mockClear();
    tax.accelerationist = { nodes: [
      { id: 'acc-other-001', category: 'Beliefs', label: 'x', description: 'd' },
      { id: 'acc-desires-900', category: 'Desires', label: 'Desire', description: 'd' },
      { id: 'acc-intentions-900', category: 'Intentions', label: 'Intent!', description: 'd' },
    ] };
  });

  it('a Desire gets the priority of ITS node, with a provisional history entry, and no operationality', () => {
    assignProvisionalWeight('accelerationist' as never, 'acc-desires-900', 'Desires' as never);
    expect(tax.updatePovNode).toHaveBeenCalledTimes(1);
    // The harness mocks computeTreePriority to 0.5; the node handed to it must be the Desire itself, not a neighbour.
    expect(computeTreePriority).toHaveBeenCalledWith(expect.objectContaining({ id: 'acc-desires-900' }));
    expect(computeOperationality).not.toHaveBeenCalled();
    expect(tax.updatePovNode).toHaveBeenCalledWith('accelerationist', 'acc-desires-900', {
      priority: 0.5,
      priority_history: [{ date: today, value: 0.5, delta: 0, reason: 'provisional — reflection' }],
    });
  });

  it('an Intention gets the operationality of ITS node, with a provisional history entry, and no priority', () => {
    assignProvisionalWeight('accelerationist' as never, 'acc-intentions-900', 'Intentions' as never);
    expect(tax.updatePovNode).toHaveBeenCalledTimes(1);
    expect(computeOperationality).toHaveBeenCalledWith(expect.objectContaining({ id: 'acc-intentions-900' }));
    expect(computeTreePriority).not.toHaveBeenCalled();
    expect(tax.updatePovNode).toHaveBeenCalledWith('accelerationist', 'acc-intentions-900', {
      operationality: 0.5,
      operationality_history: [{ date: today, value: 0.5, delta: 0, reason: 'provisional — reflection' }],
    });
  });

  it('a category that is neither Desires nor Intentions stores nothing', () => {
    assignProvisionalWeight('accelerationist' as never, 'acc-desires-900', 'Situations' as never);
    expect(tax.updatePovNode).not.toHaveBeenCalled();
  });

  it('a node that is not in the file stores nothing', () => {
    assignProvisionalWeight('accelerationist' as never, 'acc-desires-404', 'Desires' as never);
    expect(tax.updatePovNode).not.toHaveBeenCalled();
  });
});

const povNode = (id: string, extra: Record<string, unknown> = {}) => ({ id, category: 'Beliefs', label: `L ${id}`, description: `D ${id}`, ...extra });

describe('the enrichment dirty flag finds the new node by id (pins)', () => {
  const proposal = {
    kind: 'propose_new', source: 'reflection_new_item', node_id: '', reason: 'r', debate_id: 'debate-1', requires_human_review: true,
    pov: 'accelerationist', category: 'Beliefs', label: 'New Belief', description: 'A new belief', rationale: 'why',
    proposed_edges: [{ target_node_id: 'acc-beliefs-001', edge_type: 'SUPPORTS', new_node_role: 'source', rationale: 'e', confidence: 0.8 }],
  };

  it('writes _phrase_regen_pending onto the new node, merged with ITS attributes and not a neighbour\'s', async () => {
    tax.accelerationist = { nodes: [
      povNode('acc-beliefs-001', { graph_attributes: { neighbour: true } }),
    ] };
    // The node exists only once createPovNode has made it (an id already on file is refused as a collision).
    tax.createPovNode.mockImplementation(() => {
      tax.accelerationist.nodes.push(povNode('new-node-id', { graph_attributes: { mine: 1 } }));
      return 'new-node-id';
    });
    tax.edgesFile = { edges: [], last_modified: 'x' };
    useDebateStore.setState({
      activeDebateId: 'debate-1',
      activeDebate: makeSession({ active_povers: ['accelerationist'] }) as never,
      reflections: [{ pover: 'accelerationist', label: 'a', reflection_summary: 's', edits: [], new_item_proposals: [proposal] }] as never,
      newItemProposalStatus: {},
    });
    const res = await useDebateStore.getState().applyReflectionProposal('accelerationist', 0);
    expect(res.ok).toBe(true);
    const dirty = tax.updatePovNode.mock.calls.filter((c: any[]) => c[2]?.graph_attributes?._phrase_regen_pending === true);
    expect(dirty).toHaveLength(1);
    expect(dirty[0][1]).toBe('new-node-id');
    expect(dirty[0][2].graph_attributes).toEqual({ mine: 1, _phrase_regen_pending: true });
    tax.edgesFile = { edges: [] };
  });
});

describe('the reflection prompt context (pins)', () => {
  // The harness mocks the prompt builders, so the inputs handed to them are what the slice decides.
  const anInput = () => vi.mocked(formatArgumentNetworkContext).mock.calls.at(-1)![0] as Array<{ id: string; speaker: string }>;
  const commitmentsInput = () => vi.mocked(formatCommitments).mock.calls.at(-1)!;

  beforeEach(() => {
    vi.mocked(formatArgumentNetworkContext).mockClear();
    vi.mocked(formatCommitments).mockClear();
  });

  function seed(extra: Record<string, unknown>) {
    tax.accelerationist = { nodes: [povNode('acc-beliefs-001'), povNode('acc-beliefs-002')] };
    useDebateStore.setState({
      activeDebate: makeSession({
        phase: 'debate', active_povers: ['accelerationist'],
        transcript: [{ id: 'e1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'X', taxonomy_refs: [{ node_id: 'acc-beliefs-002' }], metadata: { injection_manifest: { povNodeIds: ['acc-beliefs-002'] } } }],
        ...extra,
      }) as never,
    });
  }
  const an = (speaker: string) => ({
    nodes: [{ id: 'AN-1', text: 'the claim text', speaker, source_entry_id: 'e1', taxonomy_refs: [], turn_number: 1, computed_strength: 0.5 }],
    edges: [],
  });

  it('an argument-map claim is attributed to its speaker label, not the raw id', async () => {
    seed({ argument_network: an('accelerationist') });
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(anInput()).toEqual([{ id: 'AN-1', text: 'the claim text', speaker: 'Accelerationist' }]);
  });

  it('a claim from a speaker with no label keeps the raw speaker id', async () => {
    seed({ argument_network: an('mystery-speaker') });
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(anInput()[0].speaker).toBe('mystery-speaker');
  });

  it('a camp with no recorded commitments is given empty lists', async () => {
    seed({ argument_network: an('accelerationist'), commitments: undefined });
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(commitmentsInput()[0]).toEqual({ asserted: [], conceded: [], challenged: [] });
  });

  it('recorded commitments are the ones handed to the formatter, with only this camp claims', async () => {
    const mine = { asserted: ['UNIQUE-ASSERTED-CLAIM'], conceded: ['UNIQUE-CONCEDED-CLAIM'], challenged: [] };
    seed({
      argument_network: {
        nodes: [
          { id: 'AN-1', text: 'mine', speaker: 'accelerationist', source_entry_id: 'e1', taxonomy_refs: [], turn_number: 1, computed_strength: 0.5 },
          { id: 'AN-2', text: 'theirs', speaker: 'safetyist', source_entry_id: 'e1', taxonomy_refs: [], turn_number: 1, computed_strength: 0.5 },
        ],
        edges: [],
      },
      commitments: { accelerationist: mine },
    });
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(commitmentsInput()[0]).toEqual(mine);
    expect((commitmentsInput()[1] as Array<{ id: string }>).map(n => n.id)).toEqual(['AN-1']);
  });
});

describe('reviewer tags: the seat comparison (pins)', () => {
  const proposal = {
    kind: 'propose_new', source: 'reflection_new_item', node_id: '', reason: 'r', debate_id: 'debate-1', requires_human_review: true,
    pov: 'skeptic', category: 'Beliefs', label: 'New Belief', description: 'A new belief', rationale: 'why',
    proposed_edges: [{ target_node_id: 'skp-beliefs-001', edge_type: 'SUPPORTS', new_node_role: 'source', rationale: 'e', confidence: 0.8 }],
  };
  function seed(seatTag?: string) {
    tax.skeptic = { nodes: [povNode('skp-beliefs-001')] };
    useDebateStore.setState({
      activeDebateId: 'debate-1',
      activeDebate: makeSession({ active_povers: ['skeptic'], ...(seatTag ? { seat_tags: { skeptic: { pov_tag: seatTag, tag_mode: 'scope' } } } : {}) }) as never,
      reflections: [{ pover: 'skeptic', label: 's', reflection_summary: 's', edits: [], new_item_proposals: [proposal] }] as never,
      newItemProposalStatus: {},
    });
    tax.createPovNode.mockReturnValue('skp-beliefs-990');
  }
  const written = () => tax.updatePovNode.mock.calls.find((c: any[]) => 'label' in (c[2] ?? {}))![2] as Record<string, unknown>;
  const changed = () => records().filter(r => r.message === 'reflection.new_node_tags_set_by_reviewer');

  it('the same single tag as the seat is not a change: nothing recorded, the tag is written', async () => {
    seed('critical');
    await useDebateStore.getState().applyReflectionProposal('skeptic', 0, { povTags: ['critical'] });
    expect(changed()).toHaveLength(0);
    expect(written().pov_tags).toEqual(['critical']);
  });

  it('a different choice from the seat IS recorded with the seat tag and the new tags', async () => {
    seed('critical');
    await useDebateStore.getState().applyReflectionProposal('skeptic', 0, { povTags: ['institutional'] });
    expect(changed()).toHaveLength(1);
    expect(changed()[0].data).toMatchObject({ node_id: 'skp-beliefs-990', pov: 'skeptic', seat_tag: 'critical', pov_tags: ['institutional'] });
  });

  it('choosing tags on an untagged seat is a change from the empty default (seat_tag null)', async () => {
    seed();
    await useDebateStore.getState().applyReflectionProposal('skeptic', 0, { povTags: ['critical'] });
    expect(changed()).toHaveLength(1);
    expect(changed()[0].data).toMatchObject({ seat_tag: null, pov_tags: ['critical'] });
    expect(written().pov_tags).toEqual(['critical']);
  });

  it('an empty choice on an untagged seat equals the default: no change record, but the untagged WARN and no pov_tags', async () => {
    seed();
    await useDebateStore.getState().applyReflectionProposal('skeptic', 0, { povTags: [] });
    expect(changed()).toHaveLength(0);
    expect(written()).not.toHaveProperty('pov_tags');
    expect(records().find(r => r.message.startsWith('reflection.new_node_untagged'))).toMatchObject({ level: 'warn', data: { reviewer_choice: true } });
  });

  it('a non-empty choice writes a COPY of the tags and records no untagged WARN', async () => {
    seed('critical');
    const tags = ['critical', 'institutional'];
    await useDebateStore.getState().applyReflectionProposal('skeptic', 0, { povTags: tags });
    expect(written().pov_tags).toEqual(['critical', 'institutional']);
    expect(written().pov_tags).not.toBe(tags);
    expect(records().some(r => r.message.startsWith('reflection.new_node_untagged'))).toBe(false);
  });
});
