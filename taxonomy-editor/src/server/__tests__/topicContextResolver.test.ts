// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S1b: the topic-context resolver. A fake store (path -> text) stands in for the storage backend; time is injected.
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createTopicContextResolver } from '../topicContextResolver.js';
import { createTopicRegistry } from '../topicRegistry.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const AI_PACK = fs.readFileSync(path.join(here, '..', '..', '..', '..', 'lib', 'topic', '__fixtures__', 'ai-pack-topic.json'), 'utf8');
/** A second valid manifest with a different camp set, so a context that came from the wrong root is visible. */
function twoCampManifest(): string {
  const m = JSON.parse(AI_PACK) as { camps: unknown[] };
  m.camps = m.camps.slice(0, 2);
  return JSON.stringify(m);
}

interface Rig { store: Map<string, string>; reads: { path: string; ref?: string }[]; root: { value: string }; warns: { level: string; message: string }[]; clock: { t: number }; make: (extra?: { ttlMs?: number }) => ReturnType<typeof createTopicContextResolver> }
function rig(): Rig {
  const store = new Map<string, string>();
  const reads: { path: string; ref?: string }[] = [];
  const root = { value: 'D:/data-a' };
  const warns: { level: string; message: string }[] = [];
  const clock = { t: 1_000_000 };
  // One derived topic (the built-in's id) whose data root is the live `root`: the shape every pre-F1 test ran with.
  const registry = createTopicRegistry({ settingText: undefined, derived: () => ({ dataRoot: root.value, stateRoot: root.value }), builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, warn: () => undefined });
  const make = (extra: { ttlMs?: number } = {}) => createTopicContextResolver({
    registry,
    builtinTopicId: BUILTIN_AI_MANIFEST.topic.id,
    getDataRoot: () => root.value,
    readFile: async (p, o) => { reads.push({ path: p, ...(o.ref === undefined ? {} : { ref: o.ref }) }); return store.get(p) ?? null; },
    fallback: BUILTIN_AI_MANIFEST,
    mainRef: 'main',
    warn: (level, message) => warns.push({ level, message }),
    requestTopicId: () => BUILTIN_AI_MANIFEST.topic.id,
    now: () => clock.t,
    ...extra,
  });
  return { store, reads, root, warns, clock, make };
}

describe('createTopicContextResolver (t/1969 S1b)', () => {
  it('reads topic.json under the active data root on the main ref and names that root as its packRoot', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    const ctx = await r.make().current();
    expect(ctx.campKeys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(ctx.packRoot).toBe('D:/data-a');
    expect(r.reads).toEqual([{ path: 'D:/data-a/topic.json', ref: 'main' }]);
  });

  it('a trailing slash on the root does not change the path read or the packRoot', async () => {
    const r = rig(); r.root.value = 'D:/data-a/'; r.store.set('D:/data-a/topic.json', AI_PACK);
    const ctx = await r.make().current();
    expect(ctx.packRoot).toBe('D:/data-a');
    expect(r.reads[0].path).toBe('D:/data-a/topic.json');
  });

  it('a data-root change under a running process yields the NEW root\'s camps on the next call, never the old root\'s', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/data-b/topic.json', twoCampManifest());
    const resolver = r.make();
    const a = await resolver.current();
    r.root.value = 'D:/data-b';
    const b = await resolver.current();
    expect(a.campKeys).toHaveLength(3);
    expect(b.campKeys).toEqual(['accelerationist', 'safetyist']);
    expect(b.packRoot).toBe('D:/data-b');
    r.root.value = 'D:/data-a';
    const again = await resolver.current();
    expect(again.campKeys).toHaveLength(3);
    expect(again.packRoot).toBe('D:/data-a');
    expect(r.reads.filter((x) => x.path === 'D:/data-a/topic.json')).toHaveLength(1); // switching back is served from root A's own loader
  });

  it('stats() reports the loader of EVERY root used, not only the last (Quality p/17#254)', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/data-b/topic.json', twoCampManifest());
    const resolver = r.make();
    await resolver.current();
    r.root.value = 'D:/data-b';
    await resolver.current();
    expect(Object.keys(resolver.stats()['ai-policy']).sort()).toEqual(['D:/data-a', 'D:/data-b']);
    expect(resolver.stats()['ai-policy']['D:/data-a'].main.reads).toBe(1);
    expect(resolver.stats()['ai-policy']['D:/data-b'].main.reads).toBe(1);
  });

  it('serves a loaded context for the ttl, then reads the manifest again', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    const resolver = r.make({ ttlMs: 60_000 });
    await resolver.current();
    r.clock.t += 59_000; await resolver.current();
    expect(r.reads).toHaveLength(1);
    r.clock.t += 2_000; await resolver.current();
    expect(r.reads).toHaveLength(2);
  });

  it('concurrent calls share one read', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    const resolver = r.make();
    const [x, y, z] = await Promise.all([resolver.current(), resolver.current(), resolver.current()]);
    expect(r.reads).toHaveLength(1);
    expect(x).toBe(y); expect(y).toBe(z);
  });

  it('a cold start with an INVALID manifest serves the fallback at ERROR and reports degraded on stats()', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', '{"packFormat": 99');
    const resolver = r.make();
    const ctx = await resolver.current();
    expect(ctx.campKeys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(r.warns.some((w) => w.level === 'error')).toBe(true);
    expect(resolver.stats()['ai-policy']['D:/data-a'].main.degraded).not.toBeNull();
  });

  it('a cold start with an ABSENT manifest serves the fallback at WARN, not degraded', async () => {
    const r = rig();
    const resolver = r.make();
    const ctx = await resolver.current();
    expect(ctx.campKeys).toHaveLength(3);
    expect(r.warns.map((w) => w.level)).toEqual(['warn']);
    expect(resolver.stats()['ai-policy']['D:/data-a'].main.degraded).toBeNull();
  });

  it('a manifest that goes bad after a good load keeps serving the last good context', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', twoCampManifest());
    const resolver = r.make({ ttlMs: 1_000 });
    const good = await resolver.current();
    r.store.set('D:/data-a/topic.json', '{"broken"');
    r.clock.t += 5_000;
    const after = await resolver.current();
    expect(after.campKeys).toEqual(good.campKeys);
    expect(after.campKeys).toEqual(['accelerationist', 'safetyist']);
    expect(r.reads).toHaveLength(2); // the 1 s ttl option reached the loader: it re-read after 5 s (the default 60 s would not have)
  });

  it('keeps no module state: two resolvers do not share a cache', async () => {
    const r1 = rig(); r1.store.set('D:/data-a/topic.json', AI_PACK);
    const r2 = rig(); r2.store.set('D:/data-a/topic.json', twoCampManifest());
    const [c1, c2] = [await r1.make().current(), await r2.make().current()];
    expect(c1.campKeys).toHaveLength(3);
    expect(c2.campKeys).toHaveLength(2);
  });

  it('reads only the base ref: a session overlay is never consulted', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    await r.make().current();
    expect(r.reads.every((x) => x.ref === 'main')).toBe(true);
  });

  it('an unreachable store at a cold start serves the fallback with a WARN (an outage must not stop the server)', async () => {
    const warns: string[] = [];
    const resolver = createTopicContextResolver({
      registry: createTopicRegistry({ settingText: undefined, derived: () => ({ dataRoot: 'D:/data-a', stateRoot: 'D:/data-a' }), builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, warn: () => undefined }),
      builtinTopicId: BUILTIN_AI_MANIFEST.topic.id,
      getDataRoot: () => 'D:/data-a', readFile: vi.fn(async () => { throw new Error('GitHub 503'); }),
      fallback: BUILTIN_AI_MANIFEST, mainRef: 'main', warn: (_l, m) => warns.push(m), requestTopicId: () => BUILTIN_AI_MANIFEST.topic.id,
    });
    expect((await resolver.current()).campKeys).toHaveLength(3);
    expect(warns).toHaveLength(1);
  });
});

/** A one-camp-different second topic: every id and every root differs from the AI pack's. */
function energyManifest(): string {
  const m = JSON.parse(AI_PACK) as { topic: { id: string; title: string }; camps: { id: string }[] };
  m.topic = { ...m.topic, id: 'energy-policy', title: 'Energy policy' };
  m.camps = m.camps.slice(0, 2);
  return JSON.stringify(m);
}
const TWO_TOPICS = JSON.stringify({
  default: 'ai-policy',
  topics: [
    { id: 'ai-policy', dataRoot: 'D:/data-a', stateRoot: 'D:/state-a' },
    { id: 'energy-policy', dataRoot: 'D:/topics/energy', stateRoot: 'D:/topics-state/energy' },
  ],
});
function twoTopicRig() {
  const store = new Map<string, string>();
  const warns: { level: string; message: string }[] = [];
  const clock = { t: 5_000_000 };
  const registry = createTopicRegistry({ settingText: TWO_TOPICS, derived: () => { throw new Error('not derived'); }, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, warn: () => undefined });
  // The request's topic, as the app edge supplies it: unset throws like getRequestTopicId does outside a resolved request.
  const request: { id: string | undefined } = { id: undefined };
  const resolver = createTopicContextResolver({
    registry, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id,
    getDataRoot: () => 'D:/data-a',
    readFile: async (p) => store.get(p) ?? null,
    fallback: BUILTIN_AI_MANIFEST, mainRef: 'main', warn: (level, message) => warns.push({ level, message }), now: () => clock.t,
    requestTopicId: () => { if (request.id === undefined) throw Object.assign(new Error('no topic in scope'), { code: 'request_topic_unresolved' }); return request.id; },
  });
  return { store, warns, resolver, clock, request };
}

describe('forRequest (t/2170 step B1)', () => {
  it('answers the context of the REQUEST topic, and current() stays the default topic whatever the request is', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/topics/energy/topic.json', energyManifest());
    r.request.id = 'energy-policy';
    const req = await r.resolver.forRequest();
    expect(req.packRoot).toBe('D:/topics/energy');
    expect(req.campKeys).toHaveLength(2);
    expect((await r.resolver.current()).packRoot).toBe('D:/data-a');
    r.request.id = 'ai-policy';
    expect(await r.resolver.forRequest()).toBe(await r.resolver.current()); // the default topic's request is current()'s own object
  });

  it('with no request topic in scope it rejects and never answers with the default', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    await expect(r.resolver.forRequest()).rejects.toMatchObject({ code: 'request_topic_unresolved' });
  });

  it('a request topic that cannot be loaded rejects with the 503 and never the built-in context', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/topics/energy/topic.json', '{ not json');
    r.request.id = 'energy-policy';
    await expect(r.resolver.forRequest()).rejects.toMatchObject({ code: 'topic_unavailable', httpStatus: 503 });
  });

  it('a request topic that is not listed rejects with unknown_topic', async () => {
    const r = twoTopicRig(); r.request.id = 'missing-topic';
    await expect(r.resolver.forRequest()).rejects.toMatchObject({ code: 'unknown_topic' });
  });
});

describe('forTopic (t/2159 F1)', () => {
  it('each listed topic resolves from its OWN root, and the default one is current()', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/topics/energy/topic.json', energyManifest());
    const ai = await r.resolver.forTopic('ai-policy'); const energy = await r.resolver.forTopic('energy-policy');
    expect(ai.campKeys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(ai.packRoot).toBe('D:/data-a');
    expect(energy.packRoot).toBe('D:/topics/energy');
    expect(energy.campKeys).toHaveLength(2);
    expect((await r.resolver.current()).packRoot).toBe('D:/data-a');
  });

  it('an id that is not in the list rejects with unknown_topic and never answers with the default topic', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    for (const id of ['missing-topic', 'constructor', '__proto__', '', 'AI-POLICY']) {
      await expect(r.resolver.forTopic(id)).rejects.toMatchObject({ code: 'unknown_topic' });
    }
  });

  it('breaking the manifest of topic B never changes the context of topic A, and B never answers with the camps of A', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/topics/energy/topic.json', '{ not json');
    await expect(r.resolver.forTopic('energy-policy')).rejects.toBeDefined(); // fails closed: no fallback for a non-built-in topic
    const a = await r.resolver.forTopic('ai-policy');
    expect(a.campKeys).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(a.packRoot).toBe('D:/data-a');
  });

  it('D1 (t/2168): a broken topic answers a FIXED 503 that names no path, no id and no reason, with one ERROR per window', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/topics/energy/topic.json', '{ not json');
    const failure = async () => { try { await r.resolver.forTopic('energy-policy'); } catch (e) { return e as { code?: string; httpStatus?: number; message: string }; } throw new Error('did not reject'); };
    const first = await failure();
    expect(first.code).toBe('topic_unavailable');
    expect(first.httpStatus).toBe(503);
    expect(first.message).toMatch(/This topic is not available right now/);
    expect(first.message).not.toMatch(/energy|json|manifest/i);
    expect(first.message).not.toContain('D:');
    await failure(); await failure(); // inside the window: the same refusal, no second line
    expect(r.warns.find(w => w.level === 'error' && /energy-policy/.test(w.message))!.message).toMatch(/not valid JSON/); // the reason is in the LOG, never the response
    expect(r.warns.filter(w => w.level === 'error' && /energy-policy/.test(w.message))).toHaveLength(1);
    r.clock.t += 61_000; // next window (and past the loader's ttl)
    await failure();
    expect(r.warns.filter(w => w.level === 'error' && /energy-policy/.test(w.message))).toHaveLength(2);
    expect((await r.resolver.forTopic('ai-policy')).campKeys).toHaveLength(3); // the other topic never noticed
  });

  it('D1: a topic whose store throws (unreachable) at a cold start also fails closed with the 503', async () => {
    const r = twoTopicRig();
    const resolver = createTopicContextResolver({
      registry: r.resolver.registry, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, getDataRoot: () => 'D:/data-a',
      readFile: async (p) => { if (p.startsWith('D:/topics/')) throw new Error('blob store 503'); return AI_PACK; },
      fallback: BUILTIN_AI_MANIFEST, mainRef: 'main', warn: () => undefined,
    });
    await expect(resolver.forTopic('energy-policy')).rejects.toMatchObject({ code: 'topic_unavailable', httpStatus: 503 });
    expect((await resolver.forTopic('ai-policy')).campKeys).toHaveLength(3);
  });

  it('t/2700: each read is told the id of the topic it is for, so the edge can pick that topic\'s own backend', async () => {
    const r = twoTopicRig();
    const seen: Array<{ p: string; id: string }> = [];
    const resolver = createTopicContextResolver({
      registry: r.resolver.registry, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, getDataRoot: () => 'D:/data-a',
      readFile: async (p, _o, id) => { seen.push({ p, id }); return id === 'energy-policy' ? energyManifest() : AI_PACK; },
      fallback: BUILTIN_AI_MANIFEST, mainRef: 'main', warn: () => undefined,
    });
    await resolver.forTopic('ai-policy'); await resolver.forTopic('energy-policy');
    expect(seen.find((s) => s.p.startsWith('D:/data-a'))?.id).toBe('ai-policy');
    expect(seen.find((s) => s.p.startsWith('D:/topics/'))?.id).toBe('energy-policy');
  });

  it('D1: the built-in topic is not made unavailable by a broken manifest: it still takes the fallback (t/2054 unchanged)', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', '{ not json');
    expect((await r.resolver.forTopic('ai-policy')).campKeys).toHaveLength(3);
    expect(r.warns.some(w => w.level === 'error')).toBe(true); // the invalid manifest still logs at ERROR
  });

  it('t/2825: a listed topic whose manifest names ANOTHER id fails closed with the fixed 503, and the log names both ids', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/topics/energy/topic.json', AI_PACK); // the AI pack mounted at the energy root
    await expect(r.resolver.forTopic('energy-policy')).rejects.toMatchObject({ code: 'topic_unavailable', httpStatus: 503, message: expect.not.stringMatching(/ai-policy|energy/) });
    const line = r.warns.find(w => w.level === 'error' && /energy-policy/.test(w.message))!.message;
    expect(line).toContain('names topic "ai-policy"');
    expect((await r.resolver.forTopic('ai-policy')).campKeys).toHaveLength(3); // the AI topic itself is untouched
  });

  it('t/2875: onDefaultContext gets the DEFAULT topic context on every successful answer, never another topic, never a refused one', async () => {
    const handed: string[] = [];
    const clock = { t: 9_000_000 };
    const store = new Map<string, string>([['D:/data-a/topic.json', AI_PACK], ['D:/topics/energy/topic.json', energyManifest()]]);
    const registry = createTopicRegistry({ settingText: TWO_TOPICS, derived: () => { throw new Error('not derived'); }, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, warn: () => undefined });
    const resolver = createTopicContextResolver({
      registry, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, getDataRoot: () => 'D:/data-a', readFile: async (p) => store.get(p) ?? null,
      fallback: BUILTIN_AI_MANIFEST, mainRef: 'main', warn: () => undefined, requestTopicId: () => 'ai-policy', onDefaultContext: (c) => { handed.push(String(c.id)); }, now: () => clock.t,
    });
    await resolver.forTopic('energy-policy');
    expect(handed).toEqual([]);
    await resolver.forTopic('ai-policy'); await resolver.current();
    expect(handed).toEqual(['ai-policy', 'ai-policy']);
    store.set('D:/data-a/topic.json', energyManifest()); clock.t += 61_000; // the default root now holds another topic: refused, so not handed on
    const before = handed.length;
    await expect(resolver.forTopic('ai-policy')).rejects.toBeDefined();
    expect(handed.length).toBe(before);
  });

  it('t/2825: a DERIVED one-topic list (no SITE_TOPICS) whose process root holds another topic pack is refused for the default topic too, with no fallback', async () => {
    const r = rig(); r.store.set('D:/data-a/topic.json', energyManifest());
    await expect(r.make().current()).rejects.toMatchObject({ code: 'topic_unavailable', httpStatus: 503 });
    expect(r.warns.some(w => w.level === 'error' && /names topic "energy-policy"/.test(w.message))).toBe(true);
  });

  it('t/2825: the built-in default topic is not an exit: another topic pack at its root is refused, never served under its id and never replaced by the fallback', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', energyManifest()); r.store.set('D:/topics/energy/topic.json', energyManifest());
    await expect(r.resolver.forTopic('ai-policy')).rejects.toMatchObject({ code: 'topic_unavailable', httpStatus: 503 });
    expect((await r.resolver.forTopic('energy-policy')).campKeys).toHaveLength(2);
  });

  it('t/2825: a manifest that changes its id after a good load is refused on the next read, not served as the last good one', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', AI_PACK); r.store.set('D:/topics/energy/topic.json', energyManifest());
    expect((await r.resolver.forTopic('energy-policy')).id).toBe('energy-policy');
    r.store.set('D:/topics/energy/topic.json', AI_PACK); r.clock.t += 61_000;
    await expect(r.resolver.forTopic('energy-policy')).rejects.toMatchObject({ code: 'topic_unavailable' });
  });

  it('D1: an unknown id is a 404 error, not a 503', async () => {
    const r = twoTopicRig();
    await expect(r.resolver.forTopic('nope-topic')).rejects.toMatchObject({ code: 'unknown_topic', httpStatus: 404 });
  });

  it('an ABSENT manifest for a non-built-in topic also fails closed, with no fallback context', async () => {
    const r = twoTopicRig(); r.store.set('D:/data-a/topic.json', AI_PACK);
    await expect(r.resolver.forTopic('energy-policy')).rejects.toBeDefined();
    expect(r.warns.every(w => !/built-in fallback applies/.test(w.message) || false)).toBe(true);
  });

  it('the resolver exposes the registry it was built over, which callers use to read the settings of a topic', () => {
    const r = twoTopicRig();
    expect(r.resolver.registry.ids()).toEqual(['ai-policy', 'energy-policy']);
    expect(r.resolver.registry.forTopic('energy-policy').dataRoot).toBe('D:/topics/energy');
  });

  it('current() is the DEFAULT topic of the list, not the first one', async () => {
    const store = new Map<string, string>([['D:/topics/energy/topic.json', energyManifest()], ['D:/data-a/topic.json', AI_PACK]]);
    const text = JSON.stringify({ default: 'energy-policy', topics: [
      { id: 'ai-policy', dataRoot: 'D:/data-a', stateRoot: 'D:/state-a' }, { id: 'energy-policy', dataRoot: 'D:/topics/energy', stateRoot: 'D:/topics-state/energy' }] });
    const resolver = createTopicContextResolver({
      registry: createTopicRegistry({ settingText: text, derived: () => { throw new Error('no'); }, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, warn: () => undefined }),
      builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, getDataRoot: () => 'D:/topics/energy',
      readFile: async (p) => store.get(p) ?? null, fallback: BUILTIN_AI_MANIFEST, mainRef: 'main', warn: () => undefined,
    });
    expect((await resolver.current()).packRoot).toBe('D:/topics/energy');
    expect((await resolver.forTopic('ai-policy')).packRoot).toBe('D:/data-a');
  });

  it('two topic ids that ever meet on ONE root string never share a loader: the second does not inherit the AI fallback (Security p/93#447)', async () => {
    const store = new Map<string, string>();
    const registry = createTopicRegistry({ settingText: TWO_TOPICS, derived: () => { throw new Error('no'); }, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, warn: () => undefined });
    // The default topic's live root (set-root) is pointed at the OTHER topic's root; that root has no manifest.
    const resolver = createTopicContextResolver({
      registry, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id, getDataRoot: () => 'D:/topics/energy',
      readFile: async (p) => store.get(p) ?? null, fallback: BUILTIN_AI_MANIFEST, mainRef: 'main', warn: () => undefined,
    });
    expect((await resolver.forTopic('ai-policy')).campKeys).toHaveLength(3); // the built-in topic may take the fallback
    await expect(resolver.forTopic('energy-policy')).rejects.toBeDefined(); // another topic on the same root must still fail closed
    const stats = resolver.stats();
    expect(stats['ai-policy']['D:/topics/energy'].main.fallbacks).toBe(1);
    expect(stats['energy-policy']['D:/topics/energy'].main.fallbacks).toBe(0); // its own loader, which has no fallback to take
  });

  it('the built-in fallback still stands in for the built-in topic when its manifest is absent', async () => {
    const r = twoTopicRig();
    expect((await r.resolver.forTopic('ai-policy')).campKeys).toHaveLength(3);
  });
});

describe('the resolver imports nothing of the AI pack (t/1969#9 point A)', () => {
  it('no non-test file under src/server imports the built-in manifest or context except server.ts', () => {
    const serverDir = path.join(here, '..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p); continue; }
        if (!/\.tsx?$/.test(e.name)) continue;
        const text = fs.readFileSync(p, 'utf8');
        if (/lib\/topic\/(builtinAi|builtinContext|index)\.js|BUILTIN_AI_(MANIFEST|CONTEXT)/.test(text)) offenders.push(path.relative(serverDir, p).replace(/\\/g, '/'));
      }
    };
    walk(serverDir);
    // storage/validateSiteStateCli.ts (t/2456) is a standalone operator CLI, never loaded by the server; it names the built-in topic id for its report. A request path file must not join this list.
    expect(offenders).toEqual(['server.ts', 'storage/validateSiteStateCli.ts']);
  });
});
