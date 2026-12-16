// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2163 D2c part 2: the /readyz embeddings canary of an explicit topic list, read from the default topic's own embeddings file.
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  probeEmbeddingsFile, createBootEmbeddingsReadiness, runBootEmbeddingsProbe, readyzAnswerFromBootEmbeddings, EMBEDDING_DIMENSION, type ReadText,
} from '../topicEmbeddingsReadiness.js';

const vec = (n = EMBEDDING_DIMENSION, fill = 0.25): number[] => Array.from({ length: n }, () => fill);
const file = (nodes: Record<string, unknown>): string => JSON.stringify({ model: 'm', dimension: EMBEDDING_DIMENSION, node_count: Object.keys(nodes).length, nodes });
const readOf = (text: string | null): ReadText => async () => text;

describe('probeEmbeddingsFile', () => {
  it('a file with a resolving first node is ready, and the canary is that first node id (no constant)', async () => {
    const p = await probeEmbeddingsFile('/x/embeddings.json', readOf(file({ 'bld-desires-001': { pov: 'builder', vector: vec() }, 'stw-desires-001': { vector: vec() } })));
    expect(p).toEqual({ kind: 'ready', canaryId: 'bld-desires-001', nodeCount: 2 });
  });
  it('no file is absent, which is not broken', async () => {
    expect(await probeEmbeddingsFile('/x', readOf(null))).toEqual({ kind: 'absent' });
  });
  it.each([
    ['not JSON', '{nope', 'invalid-json'],
    ['JSON without nodes', '{"model":"m"}', 'not-an-envelope'],
    ['nodes as an array', '{"nodes":[1]}', 'not-an-envelope'],
    ['a null document', 'null', 'not-an-envelope'],
    ['no nodes', file({}), 'empty'],
    ['a short vector', file({ a: { vector: vec(10) } }), 'canary-not-resolving'],
    ['an all-zero vector', file({ a: { vector: vec(EMBEDDING_DIMENSION, 0) } }), 'canary-not-resolving'],
    ['a node with no vector', file({ a: { pov: 'x' } }), 'canary-not-resolving'],
    ['a vector with a non-number', file({ a: { vector: [...vec(EMBEDDING_DIMENSION - 1), 'x'] } }), 'canary-not-resolving'],
  ])('present but broken (%s) is NOT ready: %s', async (_n, text, reason) => {
    expect(await probeEmbeddingsFile('/x', readOf(text))).toEqual({ kind: 'broken', reason });
  });
  it('a store that cannot be reached is broken (unreadable), not absent', async () => {
    const p = await probeEmbeddingsFile('/x', async () => { throw new Error('mount down'); });
    expect(p).toEqual({ kind: 'broken', reason: 'unreadable' });
  });
});

describe('runBootEmbeddingsProbe', () => {
  const run = async (derived: boolean, read: ReadText) => {
    const holder = createBootEmbeddingsReadiness(); const warn = vi.fn();
    await runBootEmbeddingsProbe({ registry: { derived, defaultId: 'tidal-power' }, holder, embeddingsPath: async () => '/pack/taxonomy/data/embeddings.json', read, warn });
    return { holder, warn };
  };
  it('a derived list never runs the probe: the holder stays unset and nothing is read', async () => {
    const read = vi.fn(async () => file({ a: { vector: vec() } }));
    const { holder, warn } = await run(true, read);
    expect(holder.get()).toEqual({ kind: 'unset' });
    expect(read).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
  it('an explicit list with no file: absent, ONE warn that names the topic', async () => {
    const { holder, warn } = await run(false, readOf(null));
    expect(holder.get()).toEqual({ kind: 'absent' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('tidal-power');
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
    await runBootEmbeddingsProbe({ registry: { derived: false, defaultId: 't' }, holder, embeddingsPath: async () => { throw new Error('no manifest'); }, read: readOf(null), warn: vi.fn() });
    expect(holder.get()).toEqual({ kind: 'broken', reason: 'unreadable' });
  });
});

describe('readyzAnswerFromBootEmbeddings', () => {
  const answer = (state: Parameters<ReturnType<typeof createBootEmbeddingsReadiness>['set']>[0]) => { const h = createBootEmbeddingsReadiness(); h.set(state); return readyzAnswerFromBootEmbeddings(h); };
  it('a context with no holder falls through', () => { expect(readyzAnswerFromBootEmbeddings(undefined)).toBeNull(); });
  it('unset falls through to today\'s check', () => { expect(answer({ kind: 'unset' })).toBeNull(); });
  it('absent is 200 ready without embeddings', () => {
    expect(answer({ kind: 'absent' })).toEqual({ statusCode: 200, body: { status: 'ready', nodeCount: null, resolves: false, embeddings: 'absent' } });
  });
  it('ready is 200 with the node count, the same body shape as today', () => {
    expect(answer({ kind: 'ready', canaryId: 'a', nodeCount: 3 })).toEqual({ statusCode: 200, body: { status: 'ready', nodeCount: 3, resolves: true } });
  });
  it('broken is 503 warming with its reason, and absent and broken never share an answer', () => {
    const b = answer({ kind: 'broken', reason: 'empty' });
    expect(b).toEqual({ statusCode: 503, body: { status: 'warming', present: true, resolves: false, reason: 'embeddings-empty' } });
    expect(b?.statusCode).not.toBe(answer({ kind: 'absent' })?.statusCode);
  });
});

describe('wiring (a source pin: a fake context would not see it)', () => {
  const read = (rel: string): string => fs.readFileSync(path.resolve(__dirname, rel), 'utf-8');
  it('server.ts runs the probe after the data root is ready and puts the holder on the context', () => {
    const src = read('../server.ts');
    expect(src).toMatch(/setDataRootReady\(\); void runBootEmbeddingsProbe\(\{ registry: topicRegistry, holder: bootEmbeddings/);
    expect(src).toMatch(/topicReadiness,\s*bootEmbeddings,/);
  });
  it('/readyz asks the boot probe BEFORE the embeddings resolution constant', () => {
    const src = read('../routes/meta.ts');
    expect(src.indexOf('readyzAnswerFromBootEmbeddings(')).toBeGreaterThan(-1);
    expect(src.indexOf('readyzAnswerFromBootEmbeddings(ctx.bootEmbeddings)')).toBeLessThan(src.indexOf('getEmbeddingsResolution();'));
  });
});
