// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1124 (pilot, packet 337138253b92): characterization of the slice's fixIntegrityErrors on the ORIGINAL code, before the
// refactor. It pins which issues are acted on, how node references and edges are repaired, which POV files and the edges file
// are marked dirty, the integrity.auto-fix record, and the exact patch passed to set().

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@bridge', () => ({ api: {} }));
const records: Array<Record<string, unknown>> = [];
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); } }) }));

const { createTaxonomyDataSlice } = await import('./taxonomyDataSlice');
const { BUILTIN_AI_CONTEXT } = await import('@lib/topic/browser');
const { bindDocumentTopic, resetDocumentTopicForTests } = await import('../../../topic/documentTopic');

type Issue = { severity: string; code: string; message: string; entityId: string; fix: string };
const issue = (code: string, entityId: string, message = '', severity = 'error'): Issue => ({ severity, code, message, entityId, fix: '' });
const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, children: [] as string[], parent_id: null as string | null, situation_refs: [] as string[], ...extra });
const file = (nodes: ReturnType<typeof node>[]) => ({ nodes });

let state: Record<string, unknown>;
const sets: Array<Record<string, unknown>> = [];

function run(): void {
  const set = (patch: Record<string, unknown>) => { sets.push(patch); };
  const slice = createTaxonomyDataSlice(set as never, (() => state) as never, {} as never);
  (slice as unknown as { fixIntegrityErrors: () => void }).fixIntegrityErrors();
}
const fixRecords = () => records.filter(r => r.message === 'integrity.auto-fix');

beforeEach(() => {
  records.length = 0;
  sets.length = 0;
  state = {
    integrityIssues: [],
    accelerationist: file([node('acc-beliefs-001'), node('acc-beliefs-002')]),
    safetyist: file([node('saf-beliefs-001')]),
    skeptic: null,
    situations: { nodes: [{ id: 'sit-001' }, { id: 'sit-002' }] },
    edgesFile: null,
    dirty: new Set<string>(),
    supersededNodes: undefined,
  };
});

describe('fixIntegrityErrors: when it does nothing (t/1124)', () => {
  it('no issues at all: no set, no record', () => {
    run();
    expect(sets).toEqual([]);
    expect(records).toEqual([]);
  });

  it('only warning-severity issues: ignored', () => {
    state.integrityIssues = [issue('DANGLING_PARENT', 'acc-beliefs-001', '', 'warning')];
    (state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[0].parent_id = 'gone';
    run();
    expect(sets).toEqual([]);
    expect((state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[0].parent_id).toBe('gone');
  });

  it('an error issue that changes nothing (unknown code, unknown entity, missing file) sets nothing', () => {
    state.integrityIssues = [
      issue('SOMETHING_ELSE', 'acc-beliefs-001'),
      issue('DANGLING_PARENT', 'acc-beliefs-777'), // no such node
      issue('DANGLING_PARENT', 'skp-beliefs-001'), // skeptic file is null
      issue('DANGLING_PARENT', 'zzz-unknown'),     // no pov
    ];
    run();
    expect(sets).toEqual([]);
    expect(records).toEqual([]);
  });

  it('a DANGLING_CHILD whose message does not name a child is not a fix', () => {
    (state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[0].children = ['gone'];
    state.integrityIssues = [issue('DANGLING_CHILD', 'acc-beliefs-001', 'something else')];
    run();
    expect(sets).toEqual([]);
    expect((state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[0].children).toEqual(['gone']);
  });
});

describe('fixIntegrityErrors: node repairs (t/1124)', () => {
  it('DANGLING_CHILD drops children that are not POV or situation nodes, keeps the rest, and marks the POV dirty', () => {
    (state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[0].children = ['acc-beliefs-002', 'gone', 'sit-001', 'saf-beliefs-001'];
    state.integrityIssues = [issue('DANGLING_CHILD', 'acc-beliefs-001', "Child 'gone' does not exist")];
    run();
    expect((state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[0].children).toEqual(['acc-beliefs-002', 'sit-001', 'saf-beliefs-001']);
    expect(sets).toHaveLength(1);
    expect([...(sets[0].dirty as Set<string>)]).toEqual(['accelerationist']);
  });

  it('DANGLING_PARENT clears parent_id', () => {
    (state.safetyist as { nodes: ReturnType<typeof node>[] }).nodes[0].parent_id = 'gone';
    state.integrityIssues = [issue('DANGLING_PARENT', 'saf-beliefs-001')];
    run();
    expect((state.safetyist as { nodes: ReturnType<typeof node>[] }).nodes[0].parent_id).toBeNull();
    expect([...(sets[0].dirty as Set<string>)]).toEqual(['safetyist']);
  });

  it('DANGLING_SITUATION_REF keeps only situation ids (a POV id is dropped)', () => {
    (state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[1].situation_refs = ['sit-001', 'sit-gone', 'acc-beliefs-001'];
    state.integrityIssues = [issue('DANGLING_SITUATION_REF', 'acc-beliefs-002')];
    run();
    expect((state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[1].situation_refs).toEqual(['sit-001']);
  });

  it('a node held as superseded is still a valid reference target', () => {
    state.supersededNodes = { accelerationist: [{ node: node('acc-beliefs-099'), index: 0 }], safetyist: [], skeptic: [] };
    (state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[0].children = ['acc-beliefs-099', 'gone'];
    state.integrityIssues = [issue('DANGLING_CHILD', 'acc-beliefs-001', "Child 'gone' x")];
    run();
    expect((state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[0].children).toEqual(['acc-beliefs-099']);
  });

  it('with no situations file, situation ids are simply absent', () => {
    state.situations = null;
    (state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[0].situation_refs = ['sit-001'];
    state.integrityIssues = [issue('DANGLING_SITUATION_REF', 'acc-beliefs-001')];
    run();
    expect((state.accelerationist as { nodes: ReturnType<typeof node>[] }).nodes[0].situation_refs).toEqual([]);
  });

  it('several POVs are all marked dirty, in the order their first fix is applied', () => {
    state.integrityIssues = [issue('DANGLING_PARENT', 'saf-beliefs-001'), issue('DANGLING_PARENT', 'acc-beliefs-001')];
    run();
    expect([...(sets[0].dirty as Set<string>)]).toEqual(['safetyist', 'accelerationist']);
  });
});

describe('fixIntegrityErrors: edge repairs (t/1124)', () => {
  const edgesFile = () => ({
    version: 1,
    edges: [
      { source: 'acc-beliefs-001', target: 'saf-beliefs-001' },
      { source: 'acc-beliefs-001', target: 'gone' },
      { source: 'gone-too', target: 'sit-001' },
      { source: 'sit-002', target: 'acc-beliefs-002' },
    ],
  });

  it.each(['EDGE_DANGLING_SOURCE', 'EDGE_DANGLING_TARGET'])('%s removes edges with an unknown endpoint, keeps situation endpoints, marks edges dirty', (code) => {
    const original = edgesFile();
    state.edgesFile = original;
    state.integrityIssues = [issue(code, 'e1')];
    run();
    expect(sets).toHaveLength(1);
    const patch = sets[0] as { edgesFile: { edges: unknown[] }; dirty: Set<string> };
    expect(patch.edgesFile.edges).toEqual([original.edges[0], original.edges[3]]);
    expect(patch.edgesFile).not.toBe(original);
    expect(original.edges).toHaveLength(4); // the original object is not mutated
    expect([...patch.dirty]).toEqual(['edges']);
  });

  it('an edge issue with no edges file does nothing', () => {
    state.integrityIssues = [issue('EDGE_DANGLING_SOURCE', 'e1')];
    run();
    expect(sets).toEqual([]);
  });

  it('an edge issue when no edge is actually dangling does nothing', () => {
    const ok = { version: 1, edges: [{ source: 'acc-beliefs-001', target: 'saf-beliefs-001' }] };
    state.edgesFile = ok;
    state.integrityIssues = [issue('EDGE_DANGLING_TARGET', 'e1')];
    run();
    expect(sets).toEqual([]);
  });

  it('edges are repaired only when an edge issue was reported: a node issue alone leaves dangling edges alone', () => {
    const original = edgesFile();
    state.edgesFile = original;
    (state.safetyist as { nodes: ReturnType<typeof node>[] }).nodes[0].parent_id = 'gone';
    state.integrityIssues = [issue('DANGLING_PARENT', 'saf-beliefs-001')];
    run();
    const patch = sets[0] as { edgesFile: unknown; dirty: Set<string> };
    expect(patch.edgesFile).toBe(original);
    expect([...patch.dirty]).toEqual(['safetyist']);
  });

  it('node fixes and edge fixes together: POVs first, then edges', () => {
    state.edgesFile = edgesFile();
    state.integrityIssues = [issue('DANGLING_PARENT', 'acc-beliefs-001'), issue('EDGE_DANGLING_SOURCE', 'e1')];
    run();
    expect([...(sets[0].dirty as Set<string>)]).toEqual(['accelerationist', 'edges']);
  });

  it('an edge issue never triggers a node fix for its entity id', () => {
    state.safetyist = file([node('saf-beliefs-001', { parent_id: 'p' })]);
    state.integrityIssues = [issue('EDGE_DANGLING_SOURCE', 'saf-beliefs-001')];
    run();
    expect((state.safetyist as { nodes: ReturnType<typeof node>[] }).nodes[0].parent_id).toBe('p');
  });
});

describe('fixIntegrityErrors: the patch and the record (t/1124)', () => {
  it('sets dirty (a new Set including the earlier entries), edgesFile, a cleared error and issue list, and embeddingDirty', () => {
    const before = new Set(['skeptic']);
    state.dirty = before;
    state.integrityIssues = [issue('DANGLING_PARENT', 'acc-beliefs-001')];
    run();
    expect(sets[0]).toEqual({ dirty: new Set(['skeptic', 'accelerationist']), edgesFile: null, saveError: null, integrityIssues: [], embeddingDirty: true });
    expect(sets[0].dirty).not.toBe(before);
    expect([...before]).toEqual(['skeptic']);
  });

  it('records one state.change info integrity.auto-fix with the issue count, removed edges and the dirty list', () => {
    state.edgesFile = { version: 1, edges: [{ source: 'acc-beliefs-001', target: 'gone' }, { source: 'x', target: 'y' }] };
    state.integrityIssues = [issue('DANGLING_PARENT', 'acc-beliefs-001'), issue('EDGE_DANGLING_SOURCE', 'e1'), issue('SOMETHING_ELSE', 'q'), issue('DANGLING_PARENT', 'acc-beliefs-001', '', 'warning')];
    run();
    expect(fixRecords()).toEqual([{
      type: 'state.change', component: 'taxonomy-store', level: 'info', message: 'integrity.auto-fix',
      data: { fixed: 3, removed_edges: 2, dirty: ['accelerationist', 'edges'] },
    }]);
  });

  it('the record is written before set() is called, and not at all when nothing changed', () => {
    let recordedWhenSet = -1;
    const set = () => { recordedWhenSet = fixRecords().length; };
    state.integrityIssues = [issue('DANGLING_PARENT', 'acc-beliefs-001')];
    const slice = createTaxonomyDataSlice(set as never, (() => state) as never, {} as never);
    (slice as unknown as { fixIntegrityErrors: () => void }).fixIntegrityErrors();
    expect(recordedWhenSet).toBe(1);
    records.length = 0;
    state.integrityIssues = [issue('SOMETHING_ELSE', 'acc-beliefs-001')];
    (slice as unknown as { fixIntegrityErrors: () => void }).fixIntegrityErrors();
    expect(fixRecords()).toEqual([]);
  });
});

describe('fixIntegrityErrors on another topic (t/3508)', () => {
  afterEach(() => { resetDocumentTopicForTests(); bindDocumentTopic(BUILTIN_AI_CONTEXT); });

  it('repairs a missing parent, child and situation in that topic\'s own camp', () => {
    resetDocumentTopicForTests();
    bindDocumentTopic({ ...BUILTIN_AI_CONTEXT, id: 'tidal-power', campKeys: ['grower'], camps: [{ ...BUILTIN_AI_CONTEXT.camps[0]!, key: 'grower', nodePrefix: 'grw-' }] } as typeof BUILTIN_AI_CONTEXT);
    const nodes = [node('grw-beliefs-001', { parent_id: 'gone' }), node('grw-beliefs-002', { children: ['gone'] }), node('grw-beliefs-003', { situation_refs: ['sit-001', 'sit-999'] })];
    state = { ...state, campKeys: ['grower'], grower: file(nodes), integrityIssues: [
      issue('DANGLING_PARENT', 'grw-beliefs-001'),
      issue('DANGLING_CHILD', 'grw-beliefs-002', "Child 'gone' does not exist"),
      issue('DANGLING_SITUATION_REF', 'grw-beliefs-003'),
    ] };
    run();
    expect(nodes.map(n => [n.parent_id, n.children, n.situation_refs])).toEqual([[null, [], []], [null, [], []], [null, [], ['sit-001']]]);
    expect([...(sets[0]!.dirty as Set<string>)]).toEqual(['grower']);
  });
});
