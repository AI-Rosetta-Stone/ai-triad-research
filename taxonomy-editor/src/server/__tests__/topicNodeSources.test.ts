// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTopicContext } from '../../../../lib/topic/context.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import type { TopicManifest } from '../../../../lib/topic/schema.js';
import type { TopicReadScope } from '../storage/topicPackReaders.js';
import { readNodeSourcesFor, clearNodeSourcesCacheForTests, NODE_SOURCES_CACHE_TTL_MS } from '../storage/topicNodeSources.js';

const recorded = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { recorded.push(r); } }) }));
beforeEach(() => { recorded.length = 0; clearNodeSourcesCacheForTests(); });

const M = BUILTIN_AI_MANIFEST as TopicManifest;
const ctxOf = (id: string, root: string, taxonomyDir: string) => createTopicContext({ ...M, topic: { ...M.topic, id, taxonomyDir } } as TopicManifest, { packRoot: root });
const A = '/data/alpha'; const B = '/data/beta';
const a = ctxOf('alpha', A, 'taxonomy/Origin');
const b = ctxOf('beta', B, 'taxonomy/data');

function backendOf(files: Record<string, string>, version = 'v1') {
  const reads: string[] = [];
  return {
    reads,
    readFile: vi.fn(async (p: string) => { reads.push(p); return p in files ? files[p] as string : null; }),
    readFileWithVersion: vi.fn(async (p: string) => { reads.push(p); return p in files ? { content: files[p] as string, version } : null; }),
  };
}
const entry = (id: string, quote: string | string[] = 'a quote') => ({ source_id: id, link_source: 'key_point', quote, doc_position: null, evidence_level: null, extraction_confidence: 0.9 });
const pack = (root: string, dir: string, nodes: Record<string, unknown[]>, docs: unknown[]) => ({
  [`${root}/${dir}/source_index.json`]: JSON.stringify({ schemaVersion: 2, nodes }),
  [`${root}/${dir}/sources-index.json`]: JSON.stringify({ schema_version: 1, source_commit: null, doc_count: docs.length, docs }),
});
const doc = (id: string, o: object = {}) => ({ id, title: `Title ${id}`, url: `https://x.example/${id}`, authors: ['An Author'], date_published: '2025-01-02', topic_tags: ['t'], one_liner: 'one', ...o });

describe('readNodeSourcesFor (t/2172 PR4b-3c)', () => {
  it('answers a node from ITS topic\'s files: references with explicit nulls for what the pack does not carry, and a card from the topic\'s own sources index', async () => {
    const s: TopicReadScope = { backend: backendOf(pack(A, 'taxonomy/Origin', { 'acc-beliefs-001': [entry('d1', ['span one', 'span two']), entry('d2')] }, [doc('d1')])), ctx: a };
    const r = await readNodeSourcesFor(s, 'acc-beliefs-001');
    expect(r.indexVersion).toBe(2);
    expect(r.sources).toHaveLength(2);
    expect(r.sources[0]).toMatchObject({ docId: 'd1', canonicalDocId: 'd1', title: 'Title d1', url: 'https://x.example/d1', datePublished: '2025-01-02', verbatim: ['span one', 'span two'], linkSource: 'key_point', extractionConfidence: 0.9, point: null, stance: null, pov: null, excerptContext: null, sourceType: null });
    expect(r.cards.d1).toEqual({ title: 'Title d1', url: 'https://x.example/d1', authors: ['An Author'], datePublished: '2025-01-02', topicTags: ['t'], oneLiner: 'one' });
    // d2 is not in the sources index: its card and reference fields are explicit nulls, never a guess
    expect(r.cards.d2).toEqual({ title: null, url: null, authors: null, datePublished: null, topicTags: null, oneLiner: null });
    expect(r.sources[1]).toMatchObject({ docId: 'd2', title: null, url: null, datePublished: null });
  });

  it('a node with no entry, an own-key-only lookup, and an absent file all answer no sources', async () => {
    const s: TopicReadScope = { backend: backendOf(pack(A, 'taxonomy/Origin', { n1: [entry('d1')] }, [doc('d1')])), ctx: a };
    for (const id of ['n2', 'constructor', '__proto__', 'toString']) expect((await readNodeSourcesFor(s, id)).sources, id).toEqual([]);
    const none: TopicReadScope = { backend: backendOf({}), ctx: ctxOf('empty', '/data/empty', 'taxonomy/x') };
    expect(await readNodeSourcesFor(none, 'n1')).toEqual({ sources: [], cited: [], cards: {}, indexVersion: 0 });
  });

  it('a copy resolves one hop to the canonical document and the card is the canonical one; an unknown target keeps the copy', async () => {
    const s: TopicReadScope = { backend: backendOf(pack(A, 'taxonomy/Origin', { n1: [entry('copy'), entry('orphan')] }, [doc('copy', { duplicate_of: 'canon' }), doc('canon', { title: 'Canonical' }), doc('orphan', { duplicate_of: 'missing' })])), ctx: a };
    const r = await readNodeSourcesFor(s, 'n1');
    expect(r.sources[0]).toMatchObject({ docId: 'copy', canonicalDocId: 'canon', title: 'Canonical' });
    expect(Object.keys(r.cards).sort()).toEqual(['canon', 'orphan']);
    expect(r.sources[1]).toMatchObject({ docId: 'orphan', canonicalDocId: 'orphan' });
  });

  it('two topics with the same node id never see each other\'s sources or cards', async () => {
    const sa: TopicReadScope = { backend: backendOf(pack(A, 'taxonomy/Origin', { n1: [entry('d1', 'alpha quote')] }, [doc('d1', { title: 'Alpha' })])), ctx: a };
    const sb: TopicReadScope = { backend: backendOf(pack(B, 'taxonomy/data', { n1: [entry('d1', 'beta quote')] }, [doc('d1', { title: 'Beta' })])), ctx: b };
    expect((await readNodeSourcesFor(sa, 'n1')).sources[0]).toMatchObject({ verbatim: 'alpha quote', title: 'Alpha' });
    expect((await readNodeSourcesFor(sb, 'n1')).sources[0]).toMatchObject({ verbatim: 'beta quote', title: 'Beta' });
    expect((await readNodeSourcesFor(sa, 'n1')).sources[0]).toMatchObject({ title: 'Alpha' });
  });

  it('a file that exists but cannot be parsed is pack_file_unreadable', async () => {
    const s: TopicReadScope = { backend: backendOf({ [`${A}/taxonomy/Origin/source_index.json`]: '{nope' }), ctx: a };
    await expect(readNodeSourcesFor(s, 'n1')).rejects.toMatchObject({ code: 'pack_file_unreadable' });
    const t: TopicReadScope = { backend: backendOf({ ...pack(A, 'taxonomy/Origin', {}, []), [`${A}/taxonomy/Origin/sources-index.json`]: '{nope' }), ctx: a };
    await expect(readNodeSourcesFor(t, 'n1')).rejects.toMatchObject({ code: 'pack_file_unreadable' });
  });

  it('is cached per topic for the TTL, shares one load between concurrent callers, reloads after the TTL, and WARNs once per load about the missing point', async () => {
    const be = backendOf(pack(A, 'taxonomy/Origin', { n1: [entry('d1')] }, [doc('d1')]));
    const s: TopicReadScope = { backend: be, ctx: a };
    let t = 1_000;
    const now = () => t;
    await Promise.all([readNodeSourcesFor(s, 'n1', { now }), readNodeSourcesFor(s, 'n1', { now }), readNodeSourcesFor(s, 'n1', { now })]);
    expect(be.reads).toHaveLength(2); // one load: the two files once each
    await readNodeSourcesFor(s, 'n1', { now });
    expect(be.reads).toHaveLength(2); // within the TTL
    expect(recorded.filter((r) => String(r.message).includes('key point'))).toHaveLength(1);
    t += NODE_SOURCES_CACHE_TTL_MS + 1;
    await readNodeSourcesFor(s, 'n1', { now });
    expect(be.reads).toHaveLength(4); // reloaded
    expect(recorded.filter((r) => String(r.message).includes('key point'))).toHaveLength(1); // unchanged file version: kept, not re-warned
  });

  it('a file whose version changed is parsed again and shows the new content', async () => {
    const files = pack(A, 'taxonomy/Origin', { n1: [entry('d1', 'old')] }, [doc('d1')]);
    let version = 'v1';
    const be = { readFile: vi.fn(), readFileWithVersion: vi.fn(async (p: string) => (p in files ? { content: files[p] as string, version } : null)) };
    const s: TopicReadScope = { backend: be, ctx: a };
    let t = 0; const now = () => t;
    expect((await readNodeSourcesFor(s, 'n1', { now })).sources[0]?.verbatim).toBe('old');
    Object.assign(files, pack(A, 'taxonomy/Origin', { n1: [entry('d1', 'new')] }, [doc('d1')])); version = 'v2';
    t += NODE_SOURCES_CACHE_TTL_MS + 1;
    expect((await readNodeSourcesFor(s, 'n1', { now })).sources[0]?.verbatim).toBe('new');
    expect(recorded.filter((r) => String(r.message).includes('key point'))).toHaveLength(2);
  });
});

describe('link kinds (t/3172)', () => {
  const link = (id: string, link_source: unknown) => ({ source_id: id, link_source, quote: null, doc_position: null, evidence_level: null, extraction_confidence: null });

  it('only evidence links are sources; a citation is listed as cited with its card; any other kind is in neither, warned once per load', async () => {
    const nodes = { n3172: [entry('d1'), link('d2', 'citation'), link('d3', 'summary_of'), link('d4', undefined), { ...entry('d5'), link_source: 'factual_claim' }] };
    const s: TopicReadScope = { backend: backendOf(pack('/data/kinds', 'taxonomy/x', nodes, [doc('d1'), doc('d2'), doc('d3')])), ctx: ctxOf('kinds', '/data/kinds', 'taxonomy/x') };
    const r = await readNodeSourcesFor(s, 'n3172');
    await readNodeSourcesFor(s, 'n3172');
    expect(r.sources.map((x) => [x.docId, x.linkSource])).toEqual([['d1', 'key_point'], ['d5', 'factual_claim']]);
    expect(r.cited).toEqual([{ docId: 'd2', canonicalDocId: 'd2', title: 'Title d2', url: 'https://x.example/d2', datePublished: '2025-01-02' }]);
    expect(Object.keys(r.cards).sort()).toEqual(['d1', 'd2', 'd5']);
    const warns = recorded.filter((x) => String(x.message).includes('unknown kind'));
    expect(warns).toHaveLength(1);
    expect(warns[0]!.message).toContain('2 link(s)');
  });

  it('a citation of a copy resolves to the canonical document', async () => {
    const s: TopicReadScope = { backend: backendOf(pack('/data/copy', 'taxonomy/x', { n1: [link('copy', 'citation')] }, [doc('copy', { duplicate_of: 'canon' }), doc('canon', { title: 'Canonical' })])), ctx: ctxOf('copies', '/data/copy', 'taxonomy/x') };
    const r = await readNodeSourcesFor(s, 'n1');
    expect(r.sources).toEqual([]);
    expect(r.cited[0]).toMatchObject({ docId: 'copy', canonicalDocId: 'canon', title: 'Canonical' });
    expect(Object.keys(r.cards)).toEqual(['canon']);
  });
});
