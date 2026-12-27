// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3561: the queue writes plain descriptions one at a time, says which failed, never overwrites a hand-fixed one, and
// saves only what it wrote itself. The taxonomy store is a plain object with the same dirty-set behaviour as the real one.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ generateText: vi.fn(), record: vi.fn() }));
vi.mock('@bridge', () => ({ api: { generateText: (...args: unknown[]) => h.generateText(...args) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));

import { missingPlainDescriptions, noteDescriptionChanged, requestPlainDescriptions, resetPlainDescriptionQueue, stopPlainDescriptions, usePlainDescriptionStore, writePlainDescriptionsAfterSave, type PlainDescriptionTarget } from './plainDescriptionQueue';

const text = (n: number) => `A formal description number ${n}, long enough to need writing`;

type Node = { id: string; description: string; plain_description?: string | null; plain_description_provenance?: string | null };

function makeStore(nodes: Node[], situationNodes: Node[] = []) {
  const saves: Array<ReadonlySet<string>> = [];
  const update = (list: Node[], id: string, updates: object, key: string) => {
    Object.assign(list.find(n => n.id === id)!, updates);
    state.dirty = new Set([...state.dirty, key]);
  };
  const state = {
    campKeys: ['accelerationist'],
    accelerationist: { nodes },
    situations: { nodes: situationNodes },
    dirty: new Set<string>(),
    updatePovNode: (_pov: string, id: string, updates: object) => update(nodes, id, updates, 'accelerationist'),
    updateSituationNode: (id: string, updates: object) => update(situationNodes, id, updates, 'situations'),
    save: vi.fn(async () => { saves.push(state.dirty); state.dirty = new Set(); }),
  };
  return { state, saves, get: () => state as unknown as PlainDescriptionTarget };
}

const jobs = () => usePlainDescriptionStore.getState().jobs;

beforeEach(() => {
  resetPlainDescriptionQueue();
  h.record.mockReset();
  h.generateText.mockReset();
  h.generateText.mockResolvedValue({ text: 'Plain.' });
});

describe('plain description queue (t/3561)', () => {
  it('writes each one, one call at a time, then saves once', async () => {
    let inFlight = 0;
    let most = 0;
    h.generateText.mockImplementation(async () => { most = Math.max(most, ++inFlight); await Promise.resolve(); inFlight--; return { text: 'Plain.' }; });
    const store = makeStore([{ id: 'a', description: text(1) }, { id: 'b', description: text(2) }], [{ id: 's', description: text(3) }]);
    await requestPlainDescriptions(store.get, ['a', 'b', 's']);
    expect(most).toBe(1);
    expect(store.state.accelerationist.nodes.map(n => n.plain_description)).toEqual(['Plain.', 'Plain.']);
    expect(store.state.situations.nodes[0].plain_description).toBe('Plain.');
    expect(store.saves).toHaveLength(1);
    expect(jobs()).toEqual({});
  });

  it('a failed call stays on the idea with its reason, logs a WARN, and the rest go on', async () => {
    h.generateText.mockRejectedValueOnce(new Error('quota exceeded'));
    const store = makeStore([{ id: 'a', description: text(1) }, { id: 'b', description: text(2) }]);
    await requestPlainDescriptions(store.get, ['a', 'b']);
    expect(jobs().a.state).toBe('failed');
    expect(jobs().a.reason).toBeTruthy();
    expect(jobs().b).toBeUndefined();
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ component: 'plain-description', level: 'warn' }));

    await requestPlainDescriptions(store.get, ['a']); // tried again
    expect(jobs()).toEqual({});
    expect(store.state.accelerationist.nodes[0].plain_description).toBe('Plain.');
  });

  it('leaves the save to the person when they have unsaved work', async () => {
    const store = makeStore([{ id: 'a', description: text(1) }]);
    store.state.dirty = new Set(['safetyist']);
    await requestPlainDescriptions(store.get, ['a']);
    expect(store.state.accelerationist.nodes[0].plain_description).toBe('Plain.');
    expect(store.state.save).not.toHaveBeenCalled();
  });

  it('does not save an edit made while a call was running', async () => {
    const store = makeStore([{ id: 'a', description: text(1) }]);
    h.generateText.mockImplementation(async () => { store.state.dirty = new Set(['safetyist']); return { text: 'Plain.' }; });
    await requestPlainDescriptions(store.get, ['a']);
    expect(store.state.save).not.toHaveBeenCalled();
  });

  it('writes from the newest text when it changed during the call and was saved', async () => {
    const store = makeStore([{ id: 'a', description: text(1) }]);
    h.generateText.mockImplementationOnce(async () => { store.state.accelerationist.nodes[0].description = text(2); return { text: 'Old.' }; });
    await requestPlainDescriptions(store.get, ['a']);
    expect(h.generateText).toHaveBeenCalledTimes(2);
    expect(store.state.accelerationist.nodes[0].plain_description).toBe('Plain.');
  });

  it('waits for the save when the newer text is not saved yet', async () => {
    const store = makeStore([{ id: 'a', description: text(1) }]);
    h.generateText.mockImplementationOnce(async () => {
      store.state.accelerationist.nodes[0].description = text(2);
      store.state.dirty = new Set(['accelerationist']);
      return { text: 'Old.' };
    });
    await requestPlainDescriptions(store.get, ['a']);
    expect(store.state.accelerationist.nodes[0].plain_description).toBeUndefined();
    expect(jobs().a.state).toBe('waiting');
  });

  it('Stop keeps the call already running and drops the rest, which show as missing again', async () => {
    const store = makeStore([{ id: 'a', description: text(1) }, { id: 'b', description: text(2) }, { id: 'c', description: text(3) }]);
    h.generateText.mockImplementation(async () => { stopPlainDescriptions(); return { text: 'Plain.' }; });
    await requestPlainDescriptions(store.get, ['a', 'b', 'c']);
    expect(h.generateText).toHaveBeenCalledTimes(1);
    expect(store.state.accelerationist.nodes.map(n => n.plain_description)).toEqual(['Plain.', undefined, undefined]);
    expect(store.saves).toHaveLength(1);
    expect(jobs()).toEqual({});
  });

  it('never overwrites a hand-fixed one', async () => {
    const store = makeStore([{ id: 'a', description: text(1), plain_description: 'By hand.', plain_description_provenance: 'human-edited' }]);
    await requestPlainDescriptions(store.get, ['a']);
    expect(h.generateText).not.toHaveBeenCalled();
    expect(store.state.accelerationist.nodes[0].plain_description).toBe('By hand.');
  });

  it('writes after the save the edits that were waiting for it, and keeps the removed-by-hand mark until then', async () => {
    const store = makeStore([{ id: 'a', description: text(1), plain_description: null }]);
    noteDescriptionChanged('a', 'human-edited');
    noteDescriptionChanged('a', null); // the next keystroke
    expect(jobs().a).toEqual({ state: 'waiting', replacedHandWritten: true });
    expect(h.generateText).not.toHaveBeenCalled();
    writePlainDescriptionsAfterSave(store.get);
    expect(jobs().a).toEqual({ state: 'queued', replacedHandWritten: true });
    await vi.waitFor(() => expect(jobs()).toEqual({}));
    expect(store.state.accelerationist.nodes[0].plain_description).toBe('Plain.');
  });

  it('lists the missing ones: ideas and situations with a full text, no plain one, not fixed by hand', () => {
    const store = makeStore(
      [
        { id: 'missing-null', description: text(1), plain_description: null },
        { id: 'missing-absent', description: text(2) },
        { id: 'has', description: text(3), plain_description: 'Plain.' },
        { id: 'empty', description: '' },
      ],
      [{ id: 'sit', description: text(4), plain_description: null }],
    );
    expect(missingPlainDescriptions(store.get())).toEqual(['missing-null', 'missing-absent', 'sit']);
  });
});
