// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2163 D2c part 2: the /readyz embeddings canary of an explicit topic list, read from the default topic's own embeddings file.
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  probeEmbeddingsFile, topicCanaryIds, createBootEmbeddingsReadiness, runBootEmbeddingsProbe, readyzAnswerFromBootEmbeddings, EMBEDDING_DIMENSION, createCanaryIdsMemo, CANARY_IDS_EMPTY_MEMORY_MS, type ReadText,
} from '../topicEmbeddingsReadiness.js';

const vec = (n = EMBEDDING_DIMENSION, fill = 0.25): number[] => Array.from({ length: n }, () => fill);
const file = (nodes: Record<string, unknown>): string => JSON.stringify({ model: 'm', dimension: EMBEDDING_DIMENSION, node_count: Object.keys(nodes).length, nodes });
const readOf = (text: string | null): ReadText => async () => text;
const IDS_ALL = ['a'];

describe('probeEmbeddingsFile', () => {
  const IDS = ['bld-desires-001', 'bld-beliefs-002'];
  it('ready when a TAXONOMY canary id resolves in the embeddings; the canary is the first one that does (no constant)', async () => {
    const p = await probeEmbeddingsFile('/x/embeddings.json', readOf(file({ 'bld-beliefs-002': { pov: 'builder', vector: vec() }, 'stw-desires-001': { vector: vec() } })), IDS);
    expect(p).toEqual({ kind: 'ready', canaryId: 'bld-beliefs-002', nodeCount: 2 });
  });
  it('a corpus that loads but is the WRONG or stale one (its nodes are not the taxonomy canaries) is NOT ready, though its own vectors are fine', async () => {
    const p = await probeEmbeddingsFile('/x', readOf(file({ 'other-desires-001': { vector: vec() }, 'other-desires-002': { vector: vec() } })), IDS);
    expect(p).toEqual({ kind: 'broken', reason: 'canary-not-resolving' });
  });
  it('a canary id that is an Object.prototype name does not resolve through the prototype', async () => {
    const p = await probeEmbeddingsFile('/x', readOf(file({ a: { vector: vec() } })), ['constructor', 'toString']);
    expect(p).toEqual({ kind: 'broken', reason: 'canary-not-resolving' });
  });
  it('no canary ids (an unreadable taxonomy) cannot be judged: NOT ready, with its own reason', async () => {
    expect(await probeEmbeddingsFile('/x', readOf(file({ a: { vector: vec() } })), [])).toEqual({ kind: 'broken', reason: 'no-canary-ids' });
  });
  it('no file is absent, which is not broken', async () => {
    expect(await probeEmbeddingsFile('/x', readOf(null), IDS_ALL)).toEqual({ kind: 'absent' });
  });
  it.each([
    ['not JSON', '{nope', 'invalid-json'],
    ['JSON without nodes', '{"model":"m"}', 'not-an-envelope'],
    ['nodes as an array', '{"nodes":[1]}', 'not-an-envelope'],
    ['nodes null', '{"nodes":null}', 'not-an-envelope'],
    ['a null document', 'null', 'not-an-envelope'],
    ['no nodes', file({}), 'empty'],
    ['a short vector', file({ a: { vector: vec(10) } }), 'canary-not-resolving'],
    ['a vector of the wrong dimension', file({ a: { vector: vec(EMBEDDING_DIMENSION + 1) } }), 'canary-not-resolving'],
    ['an all-zero vector', file({ a: { vector: vec(EMBEDDING_DIMENSION, 0) } }), 'canary-not-resolving'],
    ['a node with no vector', file({ a: { pov: 'x' } }), 'canary-not-resolving'],
    ['a vector with a non-number', file({ a: { vector: [...vec(EMBEDDING_DIMENSION - 1), 'x'] } }), 'canary-not-resolving'],
  ])('present but broken (%s) is NOT ready: %s', async (_n, text, reason) => {
    expect(await probeEmbeddingsFile('/x', readOf(text), ['a'])).toEqual({ kind: 'broken', reason });
  });
  it('a store that cannot be reached is broken (unreadable), not absent', async () => {
    const p = await probeEmbeddingsFile('/x', async () => { throw new Error('mount down'); }, IDS_ALL);
    expect(p).toEqual({ kind: 'broken', reason: 'unreadable' });
  });
});

describe('runBootEmbeddingsProbe', () => {
  const run = async (derived: boolean, read: ReadText, optional = false) => {
    const holder = createBootEmbeddingsReadiness({ absentIsReady: optional }); const warn = vi.fn();
    await runBootEmbeddingsProbe({ registry: { derived, defaultId: 'tidal-power' }, holder, embeddingsPath: async () => '/pack/taxonomy/data/embeddings.json', canaryIds: async () => ['a'], after: Promise.resolve(), read, warn });
    return { holder, warn };
  };
  it('a derived list never runs the probe: the holder stays unset and nothing is read', async () => {
    const read = vi.fn(async () => file({ a: { vector: vec() } }));
    const { holder, warn } = await run(true, read);
    expect(holder.get()).toEqual({ kind: 'unset' });
    expect(read).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
  it('a REQUIRED entry with no file: absent, ONE warn that names the topic and says it is not ready', async () => {
    const { holder, warn } = await run(false, readOf(null));
    expect(holder.get()).toEqual({ kind: 'absent' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('tidal-power');
    expect(warn.mock.calls[0][0]).toContain('requires it: not ready');
  });
  it('an OPTIONAL entry with no file: ONE warn that says it is ready without embeddings (Platform Architect p/475#38)', async () => {
    const { holder, warn } = await run(false, readOf(null), true);
    expect(holder.get()).toEqual({ kind: 'absent' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('ready without embeddings');
    expect(warn.mock.calls[0][0]).not.toContain('not ready');
  });
  it('an explicit list with a good file: ready, no warn', async () => {
    const { holder, warn } = await run(false, readOf(file({ a: { vector: vec() } })));
    expect(holder.get()).toMatchObject({ kind: 'ready', canaryId: 'a' });
    expect(warn).not.toHaveBeenCalled();
  });
  it('an explicit list with a broken file: broken, a warn with the reason', async () => {
    const { holder, warn } = await run(false, readOf('{bad'));
    expect(holder.get()).toEqual({ kind: 'broken', reason: 'invalid-json' });
    expect(warn.mock.calls[0][0]).toContain('invalid-json');
  });
  it('a path that cannot be built is broken (unreadable), never a throw', async () => {
    const holder = createBootEmbeddingsReadiness();
    await runBootEmbeddingsProbe({ registry: { derived: false, defaultId: 't' }, holder, embeddingsPath: async () => { throw new Error('no manifest'); }, canaryIds: async () => ['a'], after: Promise.resolve(), read: readOf(null), warn: vi.fn() });
    expect(holder.get()).toEqual({ kind: 'broken', reason: 'unreadable' });
  });
  it('a failed read is tried again until one succeeds, with ONE warn for the same failure (t/2941: an explicit list has no other retry)', async () => {
    const holder = createBootEmbeddingsReadiness(); const warn = vi.fn(); const pending: Array<() => void> = [];
    let reads = 0;
    const read: ReadText = async () => { if (++reads < 3) throw new Error('rate limited'); return file({ a: { vector: vec() } }); };
    await runBootEmbeddingsProbe({ registry: { derived: false, defaultId: 't' }, holder, embeddingsPath: async () => '/p', canaryIds: async () => ['a'], after: Promise.resolve(), read, warn, later: (again) => { pending.push(again); } });
    expect(holder.get()).toEqual({ kind: 'broken', reason: 'unreadable' });
    pending.shift()!(); await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()!(); await vi.waitFor(() => expect(holder.get()).toMatchObject({ kind: 'ready' }));
    expect(pending).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
  it('an absent answer is tried again too: a hosted read answers null for a rate limit (t/2941)', async () => {
    const holder = createBootEmbeddingsReadiness({ absentIsReady: true }); const warn = vi.fn(); const pending: Array<() => void> = [];
    let reads = 0;
    const read: ReadText = async () => (++reads < 2 ? null : file({ a: { vector: vec() } }));
    await runBootEmbeddingsProbe({ registry: { derived: false, defaultId: 't' }, holder, embeddingsPath: async () => '/p', canaryIds: async () => ['a'], after: Promise.resolve(), read, warn, later: (again) => { pending.push(again); } });
    expect(holder.get()).toEqual({ kind: 'absent' });
    pending.shift()!(); await vi.waitFor(() => expect(holder.get()).toMatchObject({ kind: 'ready' }));
    expect(warn).toHaveBeenCalledTimes(1);
  });
  it('a file that was read and is wrong is not retried', async () => {
    const later = vi.fn();
    await runBootEmbeddingsProbe({ registry: { derived: false, defaultId: 't' }, holder: createBootEmbeddingsReadiness(), embeddingsPath: async () => '/p', canaryIds: async () => ['a'], after: Promise.resolve(), read: readOf('{bad'), warn: vi.fn(), later });
    expect(later).not.toHaveBeenCalled();
  });
});

describe('the probe starts after the prewarm settles (Platform Architect p/475#32, point 2)', () => {
  it('nothing is read until the prewarm promise settles, then one read; a rejected prewarm still lets it run', async () => {
    const read = vi.fn(async () => file({ a: { vector: vec() } }));
    let settle: () => void = () => undefined;
    const after = new Promise<void>((r) => { settle = r; });
    const holder = createBootEmbeddingsReadiness();
    const run = runBootEmbeddingsProbe({ registry: { derived: false, defaultId: 't' }, holder, embeddingsPath: async () => '/p', canaryIds: async () => ['a'], after, read, warn: vi.fn() });
    await new Promise((r) => setImmediate(r));
    expect(read).not.toHaveBeenCalled();
    expect(holder.get()).toEqual({ kind: 'unset' });
    settle(); await run;
    expect(read).toHaveBeenCalledTimes(1);
    expect(holder.get()).toMatchObject({ kind: 'ready' });
    const h2 = createBootEmbeddingsReadiness();
    await runBootEmbeddingsProbe({ registry: { derived: false, defaultId: 't' }, holder: h2, embeddingsPath: async () => '/p', canaryIds: async () => ['a'], after: Promise.reject(new Error('prewarm failed')), read, warn: vi.fn() });
    expect(h2.get()).toMatchObject({ kind: 'ready' });
  });
});

describe('topicCanaryIds', () => {
  const resolverOf = (campKeys: string[]) => ({ current: async () => ({ campKeys, taxonomyFile: (k: string) => `/pack/taxonomy/data/${k}.json` }) });
  const camp = JSON.stringify({ nodes: [{ id: 'bld-desires-001' }, { id: 'bld-beliefs-002' }, { label: 'no id' }, { id: 7 }, { id: 'bld-x-003' }] });
  it('the first few node ids of the FIRST camp file, only string ids, capped', async () => {
    const read = vi.fn(async () => camp);
    expect(await topicCanaryIds(resolverOf(['builder', 'steward']), read, vi.fn(), 2)).toEqual(['bld-desires-001', 'bld-beliefs-002']);
    expect(read).toHaveBeenCalledWith('/pack/taxonomy/data/builder.json');
    expect(await topicCanaryIds(resolverOf(['builder']), read, vi.fn())).toEqual(['bld-desires-001', 'bld-beliefs-002', 'bld-x-003']);
  });
  it.each([
    ['no camps', resolverOf([]), camp],
    ['a missing camp file', resolverOf(['builder']), null],
    ['not JSON', resolverOf(['builder']), '{no'],
    ['nodes not an array', resolverOf(['builder']), '{"nodes":{}}'],
  ])('%s gives no ids and never throws', async (_n, resolver, text) => {
    const warn = vi.fn();
    expect(await topicCanaryIds(resolver, async () => text as string | null, warn)).toEqual([]);
  });
  it('a resolver that throws gives no ids and ONE warn that carries no message text', async () => {
    const warn = vi.fn();
    expect(await topicCanaryIds({ current: async () => { throw new Error('x'); } }, async () => camp, warn)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('readyzAnswerFromBootEmbeddings', () => {
  const answer = (state: Parameters<ReturnType<typeof createBootEmbeddingsReadiness>['set']>[0]) => { const h = createBootEmbeddingsReadiness(); h.set(state); return readyzAnswerFromBootEmbeddings(h); };
  it('a context with no holder falls through', () => { expect(readyzAnswerFromBootEmbeddings(undefined)).toBeNull(); });
  it('unset falls through to today\'s check', () => { expect(answer({ kind: 'unset' })).toBeNull(); });
  it('absent is 503 embeddings-absent by default: a topic must SAY its file is optional (today a missing file is 503 and the deploy rolls back)', () => {
    expect(answer({ kind: 'absent' })).toEqual({ statusCode: 503, body: { status: 'warming', present: false, resolves: false, reason: 'embeddings-absent' } });
  });
  it('absent is 200 ready only when the topic is marked optional (the arm t/2357 will switch)', () => {
    const h = createBootEmbeddingsReadiness({ absentIsReady: true }); h.set({ kind: 'absent' });
    expect(readyzAnswerFromBootEmbeddings(h)).toEqual({ statusCode: 200, body: { status: 'ready', nodeCount: null, resolves: false, embeddings: 'absent' } });
  });
  it('ready is 200 with the node count, the same body shape as today', () => {
    expect(answer({ kind: 'ready', canaryId: 'a', nodeCount: 3 })).toEqual({ statusCode: 200, body: { status: 'ready', nodeCount: 3, resolves: true, source: 'repo' } }); // t/2941: the topic probe reads through the backend
  });
  it('broken is 503 warming with its reason, and absent and broken never share an answer', () => {
    const b = answer({ kind: 'broken', reason: 'empty' });
    expect(b).toEqual({ statusCode: 503, body: { status: 'warming', present: true, resolves: false, reason: 'embeddings-empty' } });
    expect(b?.body.reason).not.toBe(answer({ kind: 'absent' })?.body.reason); // absent and broken keep their own reasons
  });
});

describe('an absent file is ready ONLY when the default topic is marked optional (t/2357)', () => {
  it('the holder carries the flag; the default is required, so an absent file is 503', () => {
    expect(createBootEmbeddingsReadiness().absentIsReady).toBe(false);
    expect(createBootEmbeddingsReadiness({ absentIsReady: false }).absentIsReady).toBe(false);
    expect(createBootEmbeddingsReadiness({ absentIsReady: true }).absentIsReady).toBe(true);
    const required = createBootEmbeddingsReadiness(); required.set({ kind: 'absent' });
    expect(readyzAnswerFromBootEmbeddings(required)?.statusCode).toBe(503);
  });
  it('an optional holder answers 200 ready without embeddings for an absent file, and a broken file is 503 either way', () => {
    const optional = createBootEmbeddingsReadiness({ absentIsReady: true }); optional.set({ kind: 'absent' });
    expect(readyzAnswerFromBootEmbeddings(optional)).toEqual({ statusCode: 200, body: { status: 'ready', nodeCount: null, resolves: false, embeddings: 'absent' } });
    optional.set({ kind: 'broken', reason: 'empty' });
    expect(readyzAnswerFromBootEmbeddings(optional)?.statusCode).toBe(503);
  });
  it('server.ts hands the embeddings value of the DEFAULT topic to the holder', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf-8');
    expect(src).toMatch(/createBootEmbeddingsReadiness\(\{ absentIsReady: topicRegistry\.forTopic\(topicRegistry\.defaultId\)\.derived === 'optional' \}\)/);
  });
});

describe('the two-pack fixture (Shared Lib #7655): pack-a has an embeddings file, pack-b has none', () => {
  const PACKS = path.resolve(__dirname, '../../../../lib/topic/__fixtures__/two-pack');
  const readFile: ReadText = async (p) => { try { return fs.readFileSync(p, 'utf-8'); } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; throw err; } };
  const ctxOf = (pack: string, camp: string) => ({ current: async () => ({ campKeys: [camp], taxonomyFile: (k: string) => path.join(PACKS, pack, 'taxonomy', 'data', `${k}.json`) }) });
  it('pack-a: the taxonomy canary ids resolve in its own embeddings file: ready', async () => {
    const ids = await topicCanaryIds(ctxOf('pack-a', 'builder'), readFile, vi.fn());
    expect(ids.length).toBeGreaterThan(0);
    const probe = await probeEmbeddingsFile(path.join(PACKS, 'pack-a', 'taxonomy', 'data', 'embeddings.json'), readFile, ids);
    expect(probe).toMatchObject({ kind: 'ready', nodeCount: 3 });
  });
  it('pack-a with ids of ANOTHER pack: not ready (a wrong corpus)', async () => {
    const bIds = await topicCanaryIds(ctxOf('pack-b', 'broker'), readFile, vi.fn());
    expect(bIds.length).toBeGreaterThan(0);
    const probe = await probeEmbeddingsFile(path.join(PACKS, 'pack-a', 'taxonomy', 'data', 'embeddings.json'), readFile, bIds);
    expect(probe).toEqual({ kind: 'broken', reason: 'canary-not-resolving' });
  });
  it('pack-b has no embeddings file: absent, which the default (required) reports as 503 and an optional topic as ready', async () => {
    const probe = await probeEmbeddingsFile(path.join(PACKS, 'pack-b', 'taxonomy', 'data', 'embeddings.json'), readFile, ['x']);
    expect(probe).toEqual({ kind: 'absent' });
    const h = createBootEmbeddingsReadiness(); h.set(probe);
    expect(readyzAnswerFromBootEmbeddings(h)?.statusCode).toBe(503);
    const o = createBootEmbeddingsReadiness({ absentIsReady: true }); o.set(probe);
    expect(readyzAnswerFromBootEmbeddings(o)?.statusCode).toBe(200);
  });
});

describe('wiring (a source pin: a fake context would not see it)', () => {
  const read = (rel: string): string => fs.readFileSync(path.resolve(__dirname, rel), 'utf-8');
  it('server.ts runs the probe after the data root is ready and puts the holder on the context', () => {
    const src = read('../server.ts');
    expect(src).toMatch(/setDataRootReady\(\); void runBootEmbeddingsProbe\(\{ registry: topicRegistry, holder: bootEmbeddings, after: embeddingsPrewarmSettled/);
    expect(src).toMatch(/\}\)\.finally\(markEmbeddingsPrewarmSettled\)/);
    expect(src).toMatch(/topicReadiness,\s*bootEmbeddings,/);
  });
  it('/readyz asks the boot probe (required by default) BEFORE the embeddings resolution (whose canary ids come from the taxonomy of the topic, t/2748)', () => {
    const src = read('../routes/meta.ts');
    expect(src.indexOf('readyzAnswerFromBootEmbeddings(')).toBeGreaterThan(-1);
    // the answer's own body AND status code are what is sent (a forced 200, or a dropped line, must fail here)
    // t/2748: the helper returns the boot answer whole, and the handler sends the helper answer as it is
    expect(src).toMatch(/const bootAnswer = readyzAnswerFromBootEmbeddings\(ctx\.bootEmbeddings\);\s*if \(bootAnswer\) return bootAnswer;/);
    expect(src).toContain('json(res, answer.body, answer.statusCode);');
    expect(src.indexOf('readyzAnswerFromBootEmbeddings(ctx.bootEmbeddings)')).toBeLessThan(src.indexOf('getEmbeddingsResolution((await ctx.embeddingsCanaryIds'));
  });
});

describe('createCanaryIdsMemo (t/2748)', () => {
  it('keeps the ids once found; an empty answer is remembered briefly, then the taxonomy is asked again', async () => {
    let t = 0;
    const answers: string[][] = [[], ['a-1', 'a-2']];
    const load = vi.fn(async () => answers.shift() ?? ['late']);
    const memo = createCanaryIdsMemo(load, () => t);
    expect(await memo()).toEqual([]);
    t = CANARY_IDS_EMPTY_MEMORY_MS - 1;
    expect(await memo()).toEqual([]); // inside the memory: no second read
    expect(load).toHaveBeenCalledTimes(1);
    t = CANARY_IDS_EMPTY_MEMORY_MS + 1;
    expect(await memo()).toEqual(['a-1', 'a-2']);
    expect(await memo()).toEqual(['a-1', 'a-2']);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it('concurrent probes share ONE read (single flight)', async () => {
    let release: (v: string[]) => void = () => undefined;
    const load = vi.fn(() => new Promise<string[]>((r) => { release = r; }));
    const memo = createCanaryIdsMemo(load);
    const all = Promise.all([memo(), memo(), memo()]);
    release(['x-1']);
    expect(await all).toEqual([['x-1'], ['x-1'], ['x-1']]);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('a read that throws is not remembered as ids, and the next probe asks again', async () => {
    const load = vi.fn<() => Promise<string[]>>().mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce(['ok-1']);
    const memo = createCanaryIdsMemo(load);
    await expect(memo()).rejects.toThrow('down');
    expect(await memo()).toEqual(['ok-1']);
  });
});
