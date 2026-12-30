// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3708: five quick approvals share one embedding call and one save; a failure keeps its mark and isn't paid twice.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { enqueueDetails, holdForDetails, isHeldForDetails, resetDetailsQueue, useDetailsQueueStore, type DetailsDeps, type DetailsNode } from './detailsQueue';

const nodes = new Map<string, DetailsNode>();
const written: { id: string; done: boolean }[] = [];
const statuses: Record<string, string> = {};
let heldAtSave: boolean[] = [];

function deps(over: Partial<DetailsDeps> = {}) {
  return {
    find: (job) => nodes.get(job.nodeId),
    details: vi.fn(async () => ({ audience: 'x' })),
    plain: vi.fn(async () => ({ plain_description: 'plain' })),
    embed: vi.fn(async () => [] as string[]),
    write: (job, result) => { written.push({ id: job.nodeId, done: result.done }); },
    commit: vi.fn(async (writes: () => void) => { writes(); heldAtSave = [...nodes.keys()].map(isHeldForDetails); return true; }),
    status: (id, status) => { statuses[id] = status; },
    ...over,
  } satisfies DetailsDeps;
}

const add = (id: string) => nodes.set(id, { id, description: `text of ${id}` });
const job = (nodeId: string) => ({ nodeId, pov: 'safetyist' });

beforeEach(() => {
  resetDetailsQueue();
  nodes.clear(); written.length = 0; heldAtSave = [];
  for (const key of Object.keys(statuses)) delete statuses[key];
});

describe('detailsQueue', () => {
  it('works five quick approvals with one embedding call and one save', async () => {
    const d = deps();
    const ids = ['a', 'b', 'c', 'd', 'e'];
    ids.forEach(add);
    const done = ids.map(id => enqueueDetails(job(id), d));
    expect(useDetailsQueueStore.getState().waiting).toBe(5);
    await Promise.all(done);
    expect(d.embed).toHaveBeenCalledTimes(1);
    expect(d.commit).toHaveBeenCalledTimes(1);
    expect(written).toEqual(ids.map(id => ({ id, done: true })));
    expect(heldAtSave).toEqual([true, true, true, true, true]); // the save leaves their embedding alone
    expect(useDetailsQueueStore.getState()).toEqual({ waiting: 0, failed: [] });
  });

  it('keeps the mark when the details call fails, still embeds, and a retry asks only for what is missing', async () => {
    const d = deps();
    d.details.mockRejectedValueOnce(new Error('503'));
    add('a');
    await enqueueDetails(job('a'), d);
    expect(written).toEqual([{ id: 'a', done: false }]);
    expect(d.embed).toHaveBeenCalledTimes(1);
    expect(statuses.a).toBe('error');
    expect(useDetailsQueueStore.getState().failed).toEqual([job('a')]);
    await enqueueDetails(job('a'), d);
    expect(d.plain).toHaveBeenCalledTimes(1);
    expect(written.at(-1)).toEqual({ id: 'a', done: true });
    expect(useDetailsQueueStore.getState().failed).toEqual([]);
  });

  it('reports a failed save and keeps the replies for the retry', async () => {
    const d = deps();
    d.commit.mockImplementationOnce(async (writes) => { writes(); return false; });
    add('a');
    await enqueueDetails(job('a'), d);
    expect(statuses.a).toBe('error');
    await enqueueDetails(job('a'), d);
    expect(d.details).toHaveBeenCalledTimes(1);
    expect(statuses.a).toBe('success');
  });

  it('works an idea again when its text changed during the call', async () => {
    const d = deps();
    add('a');
    d.details.mockImplementationOnce(async () => { nodes.set('a', { id: 'a', description: 'typed since' }); return {}; });
    await enqueueDetails(job('a'), d);
    expect(d.details).toHaveBeenCalledTimes(2);
    expect(written).toEqual([{ id: 'a', done: true }]);
  });

  it('asks again when the text changed between a failed try and the retry', async () => {
    const d = deps();
    d.plain.mockRejectedValueOnce(new Error('503')); // the details reply is paid for and kept
    add('a');
    await enqueueDetails(job('a'), d);
    nodes.set('a', { id: 'a', description: 'revised since' });
    await enqueueDetails(job('a'), d);
    expect(d.details).toHaveBeenCalledTimes(2);
    expect(written.at(-1)).toEqual({ id: 'a', done: true });
  });

  it('counts an idea as held from the approval, before it is queued', () => {
    holdForDetails('a');
    expect(isHeldForDetails('a')).toBe(true);
    expect(useDetailsQueueStore.getState().waiting).toBe(1);
  });
});
