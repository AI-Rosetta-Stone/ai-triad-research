// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S2: broadcastTaxonomyUpdate (Phase 5F, t/652), moved out of server.ts so it can be tested. It announces which taxonomy files a save changed, taking the names
// from the topic context (resolved once per broadcast), and never throws into the save.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { recordMock } = vi.hoisted(() => ({ recordMock: vi.fn() }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: recordMock }) }));
import { broadcastTaxonomyUpdate } from '../taxonomyBroadcast.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import { createTopicContext, type TopicContext } from '../../../../lib/topic/context.js';

const node = (id: string) => ({ id, label: id, description: id });
const nodes = (...ids: string[]) => JSON.stringify({ nodes: ids.map(node) });

function rig(topic: TopicContext | Error = BUILTIN_AI_CONTEXT, base: Record<string, string> = {}) {
  let currentCalls = 0;
  const events: [string, unknown][] = [];
  const deps = {
    topic: { current: async () => { currentCalls++; if (topic instanceof Error) throw topic; return topic; }, stats: () => ({}) },
    broadcastEvent: (t: string, d: unknown) => { events.push([t, d]); },
  };
  const backend = { readBaseFromCache: vi.fn(async (p: string) => base[p] ?? null) };
  return { deps, backend, events, calls: () => currentCalls };
}

beforeEach(() => recordMock.mockClear());

describe('broadcastTaxonomyUpdate (t/1969 S2)', () => {
  it('announces the taxonomy files a save wrote, with the changed-node count', async () => {
    const r = rig(BUILTIN_AI_CONTEXT, { 'taxonomy/Origin/skeptic.json': nodes('a') });
    await broadcastTaxonomyUpdate(r.backend, { writes: [{ path: 'taxonomy/Origin/skeptic.json', content: nodes('a', 'b') }], deletes: [] }, 'alice', r.deps);
    expect(r.events).toEqual([['taxonomy-updated', { user: 'alice', nodeCount: 1, povs: ['skeptic'] }]]);
  });

  it('a deleted taxonomy file counts as a changed POV with no node count', async () => {
    const r = rig();
    await broadcastTaxonomyUpdate(r.backend, { writes: [], deletes: ['taxonomy/Origin/safetyist.json'] }, 'alice', r.deps);
    expect(r.events).toEqual([['taxonomy-updated', { user: 'alice', nodeCount: 0, povs: ['safetyist'] }]]);
  });

  it('writes to files that are not taxonomy files announce nothing', async () => {
    const r = rig();
    await broadcastTaxonomyUpdate(r.backend, { writes: [{ path: 'topic.json', content: '{}' }, { path: 'edges.json', content: '{}' }], deletes: ['notes.txt'] }, 'alice', r.deps);
    expect(r.events).toEqual([]);
  });

  it('lists each POV once however many files and deletes name it', async () => {
    const r = rig();
    await broadcastTaxonomyUpdate(r.backend, { writes: [{ path: 'a/skeptic.json', content: nodes('x') }, { path: 'b/skeptic.json', content: nodes('y') }], deletes: ['c/skeptic.json', 'c/situations.json'] }, 'alice', r.deps);
    expect((r.events[0][1] as { povs: string[] }).povs.sort()).toEqual(['situations', 'skeptic']);
  });

  it('resolves the topic context ONCE per broadcast', async () => {
    const r = rig();
    await broadcastTaxonomyUpdate(r.backend, { writes: [{ path: 'a/skeptic.json', content: nodes('x') }, { path: 'a/safetyist.json', content: nodes('y') }], deletes: ['a/situations.json'] }, 'alice', r.deps);
    expect(r.calls()).toBe(1);
  });

  it('takes the names from the topic: another topic\'s renamed camp is announced and the built-in name it dropped is not', async () => {
    const m = structuredClone(BUILTIN_AI_MANIFEST) as { camps: { key: string; taxonomyFile: string }[] };
    m.camps[0].key = 'centrist'; m.camps[0].taxonomyFile = 'centrist.json';
    const r = rig(createTopicContext(m as never, { packRoot: 'D:/other' }));
    await broadcastTaxonomyUpdate(r.backend, { writes: [{ path: 'x/centrist.json', content: nodes('a') }, { path: 'x/accelerationist.json', content: nodes('a') }], deletes: [] }, 'alice', r.deps);
    expect((r.events[0][1] as { povs: string[] }).povs).toEqual(['centrist']);
  });

  it('a null pending announces nothing and does not resolve the topic', async () => {
    const r = rig();
    await broadcastTaxonomyUpdate(r.backend, null, 'alice', r.deps);
    expect(r.events).toEqual([]);
    expect(r.calls()).toBe(0);
  });

  it('a write whose content is not JSON still announces the POV (the count is best-effort)', async () => {
    const r = rig();
    await broadcastTaxonomyUpdate(r.backend, { writes: [{ path: 'a/skeptic.json', content: 'not json' }], deletes: [] }, 'alice', r.deps);
    expect(r.events).toEqual([['taxonomy-updated', { user: 'alice', nodeCount: 0, povs: ['skeptic'] }]]);
  });

  it('a failure to resolve the topic never throws into the save: nothing is announced and a warn is recorded', async () => {
    const r = rig(new Error('manifest unavailable'));
    await expect(broadcastTaxonomyUpdate(r.backend, { writes: [{ path: 'a/skeptic.json', content: nodes('x') }], deletes: [] }, 'alice', r.deps)).resolves.toBeUndefined();
    expect(r.events).toEqual([]);
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'server', level: 'warn', message: 'taxonomy-updated broadcast failed' }));
  });
});
