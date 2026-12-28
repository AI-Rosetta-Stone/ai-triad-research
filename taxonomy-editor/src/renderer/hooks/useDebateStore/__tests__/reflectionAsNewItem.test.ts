// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3622: a pending rewrite added as a new item under the current one.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, mockTaxonomyState, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';

const tax = mockTaxonomyState as Record<string, any>;
const current = { id: 'acc-beliefs-001', category: 'Beliefs', label: 'Open weights', description: 'A Belief about weights.', children: ['acc-beliefs-002'] };
const text = { label: 'Audit access', description: 'A Desire within accelerationist discourse for audits.' };
const edit = () => ({ edit_type: 'revise', node_id: current.id, category: 'Beliefs', status: 'pending', rationale: 'why', confidence: 'high', proposed_label: current.label, proposed_description: text.description, current_label: current.label, current_description: current.description, evidence_entries: [] });
const status = () => useDebateStore.getState().reflections[0].edits[0].status;
const add = (t = text) => useDebateStore.getState().applyReflectionEditAsNewItem('accelerationist', 0, t);

beforeEach(() => {
  tax.updatePovNode.mockClear();
  tax.deletePovNode = vi.fn();
  tax.save.mockClear();
  tax.saveError = null;
  tax.validationErrors = null;
  tax.createPovNode.mockReset().mockReturnValue('acc-desires-009');
  tax.accelerationist = { nodes: [current] };
  mockApi.generateText.mockReset().mockResolvedValue({ text: '{}' });
  useDebateStore.setState({ activeDebate: makeSession({}) as never, reflections: [{ pover: 'accelerationist', label: 'Acc', reflection_summary: '', edits: [edit()] }] as never });
});

describe('applyReflectionEditAsNewItem', () => {
  it('adds a narrower item under the current one, in the category its first sentence names, and settles the edit', async () => {
    expect(await add()).toEqual({ ok: true, nodeId: 'acc-desires-009' });
    expect(tax.createPovNode).toHaveBeenCalledWith('accelerationist', 'Desires');
    expect(tax.updatePovNode).toHaveBeenCalledWith('accelerationist', 'acc-desires-009', expect.objectContaining({ ...text, parent_id: current.id, parent_relationship: 'specializes' }), expect.objectContaining({ source: 'debate_reflection', fromNodeId: current.id }));
    // The current item only gains the child.
    expect(tax.updatePovNode.mock.calls.filter((c: unknown[]) => c[1] === current.id)).toEqual([['accelerationist', current.id, { children: ['acc-beliefs-002', 'acc-desires-009'] }]]);
    expect(status()).toBe('approved');
    expect(await add()).toMatchObject({ ok: false });
    expect(tax.createPovNode).toHaveBeenCalledTimes(1);
  });

  it('files it beside a current item that has a parent, so there is no third level (t/3623)', async () => {
    const above = { id: 'acc-beliefs-100', category: 'Beliefs', label: 'Above', description: 'A.', children: [current.id] };
    tax.accelerationist = { nodes: [above, { ...current, parent_id: above.id, parent_relationship: 'part_of' }] };
    await add();
    expect(tax.updatePovNode).toHaveBeenCalledWith('accelerationist', 'acc-desires-009', expect.objectContaining({ parent_id: above.id, parent_relationship: 'part_of' }), expect.objectContaining({ fromNodeId: current.id }));
    expect(tax.updatePovNode).toHaveBeenCalledWith('accelerationist', above.id, { children: [current.id, 'acc-desires-009'] });
    expect(tax.updatePovNode.mock.calls.filter((c: unknown[]) => c[1] === current.id)).toEqual([]);
  });

  it('takes the new item back out when the save fails, and leaves the edit pending', async () => {
    tax.save.mockImplementationOnce(async () => { tax.saveError = 'disk full'; });
    expect(await add()).toEqual({ ok: false, error: 'disk full' });
    expect(tax.deletePovNode).toHaveBeenCalledWith('accelerationist', 'acc-desires-009');
    expect(tax.updatePovNode).toHaveBeenLastCalledWith('accelerationist', current.id, { children: ['acc-beliefs-002'] });
    expect(status()).toBe('pending');
  });

  it('keeps the current category when the first sentence names none, and refuses an empty title', async () => {
    expect(await add({ label: '  ', description: 'x' })).toMatchObject({ ok: false });
    expect(tax.createPovNode).not.toHaveBeenCalled();
    await add({ label: 'Narrower', description: 'Audits widen access.' });
    expect(tax.createPovNode).toHaveBeenCalledWith('accelerationist', 'Beliefs');
  });
});
