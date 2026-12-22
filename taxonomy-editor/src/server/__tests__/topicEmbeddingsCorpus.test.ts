// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2735: the per-topic embeddings corpus loader (routes/topicEmbeddingsCorpus.ts): the topic's own file through its own backend, validated against the server's encoder space, cached per topic;
// the default topic never reads here; a failed read is thrown and not cached.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('../logger.js', () => ({ log: { server: { info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() }, api: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';
import { createTopicEmbeddingsCorpora, resolveRequestCorpus, FAILED_LOAD_MEMORY_MS } from '../routes/topicEmbeddingsCorpus.js';
import type { ServerCtx } from '../routes/context.js';

const energy = nonAiTopicContext();
const water = nonAiTopicContext({ id: 'water-policy' });
const file = (over: Record<string, unknown> = {}): string => JSON.stringify({ model: 'all-MiniLM-L6-v2', dimension: 384, node_count: 2, nodes: { 'utl-1': { pov: 'utl', vector: [1] }, 'utl-2': { pov: 'utl', vector: [2] } }, ...over });
function backend(content: string | null | (() => never)) {
  const reads: string[] = [];
  return { reads, readFile: async (p: string) => { reads.push(p); if (typeof content === 'function') content(); return content as string | null; } };
}
const scope = (ctx: typeof energy, b: ReturnType<typeof backend>) => ({ backend: b, ctx });

beforeEach(() => { h.warn.mockReset(); });

describe('createTopicEmbeddingsCorpora (t/2735)', () => {
  it('loads the topic own embeddings.json once and caches it per topic', async () => {
    const e = backend(file()); const w = backend(file({ nodes: { 'wat-1': { pov: 'w', vector: [3] } } }));
    const corpora = createTopicEmbeddingsCorpora();
    expect(Object.keys((await corpora.get(scope(energy, e)))!.nodes)).toEqual(['utl-1', 'utl-2']);
    await corpora.get(scope(energy, e));
    expect(Object.keys((await corpora.get(scope(water, w)))!.nodes)).toEqual(['wat-1']);
    expect(e.reads).toHaveLength(1); expect(w.reads).toHaveLength(1);
    expect(h.warn).not.toHaveBeenCalled();
  });
  it('no file: absent (null), one WARN per load not per request', async () => {
    const corpora = createTopicEmbeddingsCorpora();
    const b = backend(null);
    expect(await corpora.get(scope(energy, b))).toBeNull();
    expect(await corpora.get(scope(energy, b))).toBeNull();
    expect(h.warn).toHaveBeenCalledTimes(1);
  });
  it.each([['another model', { model: 'other-model' }], ['another dimension', { dimension: 768 }], ['no nodes', { nodes: null }]])('an envelope with %s is treated as absent, with a WARN', async (_n, over) => {
    expect(await createTopicEmbeddingsCorpora().get(scope(energy, backend(file(over))))).toBeNull();
    expect(h.warn).toHaveBeenCalledTimes(1);
  });
  it('a read that fails is thrown, and remembered only briefly: within the memory window the next requests answer the failure without a read; after it, the topic is read again', async () => {
    let t = 0;
    const corpora = createTopicEmbeddingsCorpora({ now: () => t });
    const bad = backend(() => { throw new Error('backend down'); });
    await expect(corpora.get(scope(energy, bad))).rejects.toBeTruthy();
    t = FAILED_LOAD_MEMORY_MS - 1;
    await expect(corpora.get(scope(energy, bad))).rejects.toBeTruthy();
    expect(bad.reads).toHaveLength(1);
    t = FAILED_LOAD_MEMORY_MS + 1;
    await expect(corpora.get(scope(energy, bad))).rejects.toBeTruthy();
    expect(bad.reads).toHaveLength(2);
  });
  it('one topic failing does not make another topic fail, and a recovered topic loads again', async () => {
    let t = 0;
    const corpora = createTopicEmbeddingsCorpora({ now: () => t });
    await expect(corpora.get(scope(energy, backend(() => { throw new Error('down'); })))).rejects.toBeTruthy();
    expect(await corpora.get(scope(water, backend(file())))).not.toBeNull();
    t = FAILED_LOAD_MEMORY_MS + 1;
    expect(await corpora.get(scope(energy, backend(file())))).not.toBeNull();
  });
  it('the node map has no prototype: an inherited name is a miss, not a hit (Security p/93#644)', async () => {
    const corpus = (await createTopicEmbeddingsCorpora().get(scope(energy, backend(file()))))!;
    expect(corpus.nodes['constructor']).toBeUndefined();
    expect(corpus.nodes['__proto__']).toBeUndefined();
    expect(corpus.nodes['utl-1']).toBeDefined();
  });
});

describe('resolveRequestCorpus (t/2735)', () => {
  const ctxFor = (topic: unknown, b?: ReturnType<typeof backend>) => ({ defaultTopicId: BUILTIN_AI_CONTEXT.id, topic: { forRequest: async () => topic }, topicBackends: { get: async () => ({ backend: b }) } }) as unknown as ServerCtx;
  it('the default topic: no corpus option, the process-wide count, and nothing is read', async () => {
    const b = backend(file());
    const r = await resolveRequestCorpus(ctxFor(BUILTIN_AI_CONTEXT, b), createTopicEmbeddingsCorpora());
    expect(r).toEqual({ corpusOpt: {}, nodeCount: null }); expect(b.reads).toEqual([]);
  });
  it('another topic: its own corpus and its own node count', async () => {
    const r = await resolveRequestCorpus(ctxFor(energy, backend(file())), createTopicEmbeddingsCorpora());
    expect(r.nodeCount).toBe(2); expect(Object.keys(r.corpusOpt.corpus!.nodes)).toEqual(['utl-1', 'utl-2']);
  });
  it('another topic with no corpus: corpus null (every id a miss) and count 0', async () => {
    const r = await resolveRequestCorpus(ctxFor(energy, backend(null)), createTopicEmbeddingsCorpora());
    expect(r).toEqual({ corpusOpt: { corpus: null }, nodeCount: 0 });
  });
});
