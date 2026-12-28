// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of taxonomyDataSlice's id lookups (getLabelForId, getDescriptionForId)
// and updatePovNode's state update (the set callback) before they are refactored. The slice is driven through a plain
// state object, with the bridge and the flight recorder stubbed.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const records: Array<Record<string, unknown>> = [];
vi.mock('@bridge', () => ({ api: {} }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); } }) }));

const { createTaxonomyDataSlice } = await import('./taxonomyDataSlice');

type S = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function makeSlice(initial: S = {}): { s: S; slice: S } {
  const s: S = {};
  const set = (u: unknown) => { Object.assign(s, typeof u === 'function' ? (u as (x: S) => S)(s) : u); };
  const get = () => s;
  const slice = createTaxonomyDataSlice(set as never, get as never, {} as never) as unknown as S;
  Object.assign(s, slice, initial);
  return { s, slice };
}
const node = (id: string, extra: S = {}) => ({ id, category: 'Beliefs', label: `L-${id}`, description: `D-${id}`, parent_id: null, children: [], situation_refs: [], ...extra });

describe('getLabelForId / getDescriptionForId (t/1035)', () => {
  const state = (): S => ({
    policyRegistry: [{ id: 'pol-001', action: 'Act', description: 'PolDesc' }, { id: 'pol-002', action: '', description: '' }],
    situations: { nodes: [{ id: 'sit-001', label: 'Sit', description: 'SitDesc' }, { id: 'sit-002', label: '', description: '' }] },
    conflicts: [{ claim_id: 'conflict-001', claim_label: 'Claim' }, { claim_id: 'conflict-002', claim_label: '' }],
    accelerationist: { nodes: [node('acc-beliefs-001'), node('acc-beliefs-002', { label: '', description: '' })] },
    safetyist: { nodes: [] }, skeptic: { nodes: [] },
  });

  it('a policy id reads the registry action and description, with an empty string for a miss or an empty field', () => {
    const { s } = makeSlice(state());
    expect(s.getLabelForId('pol-001')).toBe('Act');
    expect(s.getDescriptionForId('pol-001')).toBe('PolDesc');
    expect(s.getLabelForId('pol-002')).toBe('');
    expect(s.getDescriptionForId('pol-002')).toBe('');
    expect(s.getLabelForId('pol-999')).toBe('');
    expect(s.getDescriptionForId('pol-999')).toBe('');
  });

  it('a policy id with no registry loaded gives an empty string', () => {
    const { s } = makeSlice({ ...state(), policyRegistry: null });
    expect(s.getLabelForId('pol-001')).toBe('');
    expect(s.getDescriptionForId('pol-001')).toBe('');
  });

  it('a situation id reads the situations file, with an empty string for a miss, an empty field or no file', () => {
    const { s } = makeSlice(state());
    expect(s.getLabelForId('sit-001')).toBe('Sit');
    expect(s.getDescriptionForId('sit-001')).toBe('SitDesc');
    expect(s.getLabelForId('sit-002')).toBe('');
    expect(s.getDescriptionForId('sit-002')).toBe('');
    expect(s.getLabelForId('sit-999')).toBe('');
    const none = makeSlice({ ...state(), situations: null }).s;
    expect(none.getLabelForId('sit-001')).toBe('');
    expect(none.getDescriptionForId('sit-001')).toBe('');
  });

  it('a conflict id reads the claim label (a description lookup finds no node and gives an empty string)', () => {
    const { s } = makeSlice(state());
    expect(s.getLabelForId('conflict-001')).toBe('Claim');
    expect(s.getLabelForId('conflict-002')).toBe('');
    expect(s.getLabelForId('conflict-999')).toBe('');
    expect(s.getDescriptionForId('conflict-001')).toBe('');
  });

  it('a POV node id reads the node, with an empty string for a miss; an unknown prefix gives an empty string', () => {
    const { s } = makeSlice(state());
    expect(s.getLabelForId('acc-beliefs-001')).toBe('L-acc-beliefs-001');
    expect(s.getDescriptionForId('acc-beliefs-001')).toBe('D-acc-beliefs-001');
    expect(s.getLabelForId('acc-beliefs-002')).toBe('');
    expect(s.getDescriptionForId('acc-beliefs-002')).toBe('');
    expect(s.getLabelForId('acc-beliefs-999')).toBe('');
    expect(s.getLabelForId('zzz-1')).toBe('');
    expect(s.getDescriptionForId('zzz-1')).toBe('');
  });
});

describe('updatePovNode state update (t/1035)', () => {
  beforeEach(() => { records.length = 0; vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-05T12:00:00Z')); });
  afterEach(() => vi.useRealTimers());

  const base = (): S => ({
    accelerationist: { last_modified: '2026-01-01', nodes: [node('acc-beliefs-001', { plain_description: 'plain' }), node('acc-beliefs-002')] },
    dirty: new Set(['skeptic']), embeddingDirty: false,
  });

  it('a label change records history with the interactive source, marks the file dirty and stamps last_modified', () => {
    const { s } = makeSlice(base());
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'New' });
    const n = s.accelerationist.nodes[0];
    expect(n.label).toBe('New');
    expect(n.label_history).toEqual([{ date: '2026-12-05', previous: 'L-acc-beliefs-001', value: 'New', source: 'interactive' }]);
    expect(n.description_history).toBeUndefined();
    expect(n.plain_description).toBe('plain');
    expect(s.accelerationist.last_modified).toBe('2026-12-05');
    expect([...s.dirty].sort()).toEqual(['accelerationist', 'skeptic']);
    expect(s.embeddingDirty).toBe(true);
    expect(s.accelerationist.nodes[1].label).toBe('L-acc-beliefs-002');
  });

  it('a description change records history, clears plain_description, and carries source, debate id and reason', () => {
    const { s } = makeSlice(base());
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { description: 'New D' }, { source: 'debate', debateId: 'deb-1', reason: 'because' });
    const n = s.accelerationist.nodes[0];
    expect(n.description_history).toEqual([{ date: '2026-12-05', previous: 'D-acc-beliefs-001', value: 'New D', source: 'debate', debate_id: 'deb-1', reason: 'because' }]);
    expect(n.plain_description).toBeNull();
    expect(n.label_history).toBeUndefined();
  });

  it('a description change clears the plain description provenance marker with it; a label change keeps both (t/1898)', () => {
    const initial = base();
    initial.accelerationist.nodes[0].plain_description_provenance = 'human-edited';
    const { s } = makeSlice(initial);
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'New' });
    expect(s.accelerationist.nodes[0].plain_description_provenance).toBe('human-edited');
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { description: 'New D' });
    expect(s.accelerationist.nodes[0].plain_description).toBeNull();
    expect(s.accelerationist.nodes[0].plain_description_provenance).toBeNull();
  });

  it('a situation description change clears the plain description and its provenance marker; a label change keeps both (t/1898)', () => {
    const { s } = makeSlice({
      situations: { nodes: [{ id: 'sit-001', label: 'Sit', description: 'SitDesc', plain_description: 'plain', plain_description_provenance: 'human-edited', interpretations: {} }], last_modified: 'x' },
      accelerationist: { nodes: [] }, safetyist: { nodes: [] }, skeptic: { nodes: [] },
    });
    s.updateSituationNode('sit-001', { label: 'New label' });
    expect(s.situations.nodes[0].plain_description).toBe('plain');
    expect(s.situations.nodes[0].plain_description_provenance).toBe('human-edited');
    s.updateSituationNode('sit-001', { description: 'New SitDesc' });
    expect(s.situations.nodes[0].plain_description).toBeNull();
    expect(s.situations.nodes[0].plain_description_provenance).toBeNull();
  });

  it('history appends to the existing entries; an unchanged value adds none', () => {
    const initial = base();
    initial.accelerationist.nodes[0].label_history = [{ date: 'old', previous: 'a', value: 'b', source: 'x' }];
    const { s } = makeSlice(initial);
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'Again' });
    expect(s.accelerationist.nodes[0].label_history).toHaveLength(2);
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'Again', description: 'D-acc-beliefs-001' });
    expect(s.accelerationist.nodes[0].label_history).toHaveLength(2);
    expect(s.accelerationist.nodes[0].description_history).toBeUndefined();
    expect(s.accelerationist.nodes[0].plain_description).toBe('plain');
  });

  it('a debate id or reason that is empty is left out of the entry', () => {
    const { s } = makeSlice(base());
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'X' }, { source: 'debate', debateId: '', reason: '' });
    expect(s.accelerationist.nodes[0].label_history[0]).toEqual({ date: '2026-12-05', previous: 'L-acc-beliefs-001', value: 'X', source: 'debate' });
  });

  it('a debate id alone, or a reason alone, is carried on a label and on a description entry', () => {
    const { s } = makeSlice(base());
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'A', description: 'B' }, { source: 'debate', debateId: 'deb-9' });
    expect(s.accelerationist.nodes[0].label_history[0]).toEqual({ date: '2026-12-05', previous: 'L-acc-beliefs-001', value: 'A', source: 'debate', debate_id: 'deb-9' });
    expect(s.accelerationist.nodes[0].description_history[0]).toEqual({ date: '2026-12-05', previous: 'D-acc-beliefs-001', value: 'B', source: 'debate', debate_id: 'deb-9' });
    s.updatePovNode('accelerationist', 'acc-beliefs-002', { label: 'C', description: 'D' }, { source: 'debate', reason: 'why' });
    expect(s.accelerationist.nodes[1].label_history[0]).toEqual({ date: '2026-12-05', previous: 'L-acc-beliefs-002', value: 'C', source: 'debate', reason: 'why' });
    expect(s.accelerationist.nodes[1].description_history[0]).toEqual({ date: '2026-12-05', previous: 'D-acc-beliefs-002', value: 'D', source: 'debate', reason: 'why' });
  });

  it('left-out changes are recorded on the description entry, and only when there are any (t/3604)', () => {
    const { s } = makeSlice(base());
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'A', description: 'B' }, { source: 'debate', leftOut: ['drops X'] });
    expect(s.accelerationist.nodes[0].description_history[0].left_out).toEqual(['drops X']);
    expect(s.accelerationist.nodes[0].label_history[0].left_out).toBeUndefined();
    s.updatePovNode('accelerationist', 'acc-beliefs-002', { description: 'D' }, { source: 'debate', leftOut: [] });
    expect(s.accelerationist.nodes[1].description_history[0]).not.toHaveProperty('left_out');
  });

  it('a new item made from another names it in its first history entry (t/3623)', () => {
    const { s } = makeSlice(base());
    s.updatePovNode('accelerationist', 'acc-beliefs-002', { description: 'D' }, { source: 'debate_reflection', fromNodeId: 'acc-beliefs-001' });
    expect(s.accelerationist.nodes[1].description_history[0].from_node_id).toBe('acc-beliefs-001');
  });

  it('an update without label or description changes only those fields and adds no history', () => {
    const { s } = makeSlice(base());
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { parent_id: 'acc-beliefs-002' });
    const n = s.accelerationist.nodes[0];
    expect(n.parent_id).toBe('acc-beliefs-002');
    expect(n.label_history).toBeUndefined();
    expect(n.description_history).toBeUndefined();
  });

  it('a POV file that is not loaded leaves the state unchanged', () => {
    const { s } = makeSlice({ accelerationist: null, dirty: new Set(), embeddingDirty: false });
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'X' });
    expect(s.accelerationist).toBeNull();
    expect(s.dirty.size).toBe(0);
    expect(s.embeddingDirty).toBe(false);
  });

  it('a category that does not match the id is rejected with no change and a console error', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { s } = makeSlice(base());
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { category: 'Desires' });
    expect(err).toHaveBeenCalledTimes(1);
    expect(String(err.mock.calls[0][0])).toContain('[taxonomy-editor] updatePovNode rejected'.replace('taxonomy-editor', 'taxonomy-store'));
    expect(s.accelerationist.nodes[0].category).toBe('Beliefs');
    expect(s.dirty.has('accelerationist')).toBe(false);
    err.mockRestore();
  });

  it('records the called event with the field names and the edit source', () => {
    const { s } = makeSlice(base());
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'X', description: 'Y' }, { source: 'debate' });
    expect(records[0]).toEqual({ type: 'state.change', component: 'taxonomy-store', level: 'debug', message: 'updatePovNode.called', data: { pov: 'accelerationist', nodeId: 'acc-beliefs-001', fields: ['label', 'description'], editSource: 'debate' } });
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'Z' });
    expect((records[records.length - 1].data as { editSource: string }).editSource).toBe('manual');
  });
});
