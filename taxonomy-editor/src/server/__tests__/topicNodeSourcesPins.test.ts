// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2172 PR4b: pins for the behaviours Quality's review of #7928 found unpinned (p/17#387, groups 4 to 9): the card-once and entry guards, the file-shape fallbacks, the explicit nulls,
 * the four cache rules (TTL boundary, both versions, empty version, a kept entry renews its clock), the docs-list guard, and the snapshot mojibake repair.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTopicContext } from '../../../../lib/topic/context.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import type { TopicManifest } from '../../../../lib/topic/schema.js';
import type { TopicReadScope } from '../storage/topicPackReaders.js';
import { readNodeSourcesFor, clearNodeSourcesCacheForTests, NODE_SOURCES_CACHE_TTL_MS } from '../storage/topicNodeSources.js';
import { resolveSourceDocumentFor } from '../storage/topicPackFileReaders.js';
import { clearDuplicateOfMemoForTests } from '../storage/sourceDuplicateOf.js';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => undefined }) }));
beforeEach(() => { clearNodeSourcesCacheForTests(); clearDuplicateOfMemoForTests(); });

const M = BUILTIN_AI_MANIFEST as TopicManifest;
const A = '/data/alpha';
const D = `${A}/taxonomy/Origin`;
const SRC = `${D}/source_index.json`;
const IDX = `${D}/sources-index.json`;
const a = createTopicContext({ ...M, topic: { ...M.topic, id: 'alpha', taxonomyDir: 'taxonomy/Origin' } } as TopicManifest, { packRoot: A });

/** A versioned backend whose files and per-file versions can change between calls. */
function mutableBackend(files: Record<string, string>, versions: Record<string, string>) {
  const reads: string[] = [];
  return {
    files, versions, reads,
    readFile: vi.fn(async (p: string) => (p in files ? files[p] as string : null)),
    readFileWithVersion: vi.fn(async (p: string) => { reads.push(p); return p in files ? { content: files[p] as string, version: versions[p] ?? '' } : null; }),
  };
}
const entry = (id: unknown, o: object = {}) => ({ source_id: id, link_source: 'key_point', quote: 'q', doc_position: null, evidence_level: null, extraction_confidence: 0.5, ...o });
const doc = (id: string, o: object = {}) => ({ id, title: `Title ${id}`, url: `https://x.example/${id}`, authors: ['An'], date_published: '2025-01-02', topic_tags: ['t'], one_liner: 'one', ...o });
const srcFile = (nodes: unknown, extra: object = {}) => JSON.stringify({ schemaVersion: 2, nodes, ...extra });
const idxFile = (docs: unknown[]) => JSON.stringify({ schema_version: 1, docs });
const scopeOf = (be: ReturnType<typeof mutableBackend>): TopicReadScope => ({ backend: be, ctx: a });

describe('readNodeSourcesFor pins (Quality p/17#387)', () => {
  it('group 4: an entry whose source_id is not a string is dropped; two entries for one document give two references and ONE card', async () => {
    const be = mutableBackend({ [SRC]: srcFile({ n1: [entry(7), entry(null), entry('d1'), entry('d1', { quote: 'second' })] }), [IDX]: idxFile([doc('d1')]) }, { [SRC]: 'v1', [IDX]: 'v1' });
    const r = await readNodeSourcesFor(scopeOf(be), 'n1');
    expect(r.sources.map((s) => s.docId)).toEqual(['d1', 'd1']);
    expect(r.sources.map((s) => s.verbatim)).toEqual(['q', 'second']);
    expect(Object.keys(r.cards)).toEqual(['d1']);
  });

  it('group 5: the file shape fallbacks: `sources` instead of `nodes`, a bare map, `schema_version` in snake case, non-array values ignored', async () => {
    const files = (src: string) => ({ [SRC]: src, [IDX]: idxFile([doc('d1')]) });
    const v = { [SRC]: 'v1', [IDX]: 'v1' };
    const viaSources = await readNodeSourcesFor(scopeOf(mutableBackend(files(JSON.stringify({ schemaVersion: 3, sources: { n1: [entry('d1')] } })), v)), 'n1');
    expect(viaSources.sources).toHaveLength(1);
    expect(viaSources.indexVersion).toBe(3);
    clearNodeSourcesCacheForTests();
    const bare = await readNodeSourcesFor(scopeOf(mutableBackend(files(JSON.stringify({ n1: [entry('d1')] })), v)), 'n1');
    expect(bare.sources).toHaveLength(1);
    expect(bare.indexVersion).toBe(0);
    clearNodeSourcesCacheForTests();
    const snake = await readNodeSourcesFor(scopeOf(mutableBackend(files(JSON.stringify({ schema_version: 5, nodes: { n1: [entry('d1')] } })), v)), 'n1');
    expect(snake.indexVersion).toBe(5);
    clearNodeSourcesCacheForTests();
    const camelWins = await readNodeSourcesFor(scopeOf(mutableBackend(files(JSON.stringify({ schemaVersion: 2, schema_version: 5, nodes: { n1: [entry('d1')] } })), v)), 'n1');
    expect(camelWins.indexVersion).toBe(2);
    clearNodeSourcesCacheForTests();
    const nonArray = await readNodeSourcesFor(scopeOf(mutableBackend(files(srcFile({ n1: { source_id: 'd1' }, n2: 'x', n3: [entry('d1')] })), v)), 'n1');
    expect(nonArray.sources).toEqual([]);
    expect((await readNodeSourcesFor(scopeOf(mutableBackend(files(srcFile({ n1: { source_id: 'd1' }, n3: [entry('d1')] })), v)), 'n3')).sources).toHaveLength(1);
  });

  it('group 6: explicit nulls (never undefined) for what the entry lacks; a link with no known kind is left out (t/3172); a span array is stringified per span', async () => {
    const be = mutableBackend({ [SRC]: srcFile({ n1: [{ source_id: 'd1', link_source: 'key_point' }, entry('d1', { link_source: 5 }), entry('d1', { quote: ['one', 2, null], doc_position: { p: 1 }, evidence_level: 'high' })] }), [IDX]: idxFile([doc('d1')]) }, { [SRC]: 'v1', [IDX]: 'v1' });
    const r = await readNodeSourcesFor(scopeOf(be), 'n1');
    const bare = r.sources[0] as unknown as Record<string, unknown>;
    expect(bare.docPosition).toBeNull();
    expect(bare.evidenceLevel).toBeNull();
    expect(bare.extractionConfidence).toBeNull();
    expect(bare.linkSource).toBe('key_point');
    expect(bare.verbatim).toBe('');
    const rich = r.sources[1] as unknown as Record<string, unknown>;
    expect(r.sources).toHaveLength(2); // the link_source 5 entry is in neither list
    expect(rich.verbatim).toEqual(['one', '2', 'null']);
    expect(rich.docPosition).toEqual({ p: 1 });
    expect(rich.evidenceLevel).toBe('high');
  });

  it('group 8: a docs list with entries that are null, not objects or without a string id is skipped; the good entry still answers', async () => {
    const be = mutableBackend({ [SRC]: srcFile({ n1: [entry('d1'), entry('5')] }), [IDX]: idxFile([null, 'x', { title: 'no id' }, { id: 5, title: 'numeric id' }, doc('d1')]) }, { [SRC]: 'v1', [IDX]: 'v1' });
    const r = await readNodeSourcesFor(scopeOf(be), 'n1');
    expect(r.sources[0]).toMatchObject({ docId: 'd1', title: 'Title d1' });
    expect(r.sources[1]).toMatchObject({ docId: '5', title: null });
    expect(Object.keys(r.cards).sort()).toEqual(['5', 'd1']);
  });
});

describe('group 7: the four cache rules (an injected clock; the file CONTENT changes while the version may not, so a keep and a rebuild are distinguishable)', () => {
  const setup = (versions: Record<string, string>) => {
    clearNodeSourcesCacheForTests(); // one module-level cache per topic id: every scenario starts empty
    const be = mutableBackend({ [SRC]: srcFile({ n1: [entry('d1', { quote: 'old' })] }), [IDX]: idxFile([doc('d1')]) }, versions);
    let t = 10_000;
    const now = () => t;
    const advance = (ms: number) => { t += ms; };
    const verbatim = async () => (await readNodeSourcesFor(scopeOf(be), 'n1', { now })).sources[0]?.verbatim;
    const edit = () => { be.files[SRC] = srcFile({ n1: [entry('d1', { quote: 'new' })] }); };
    return { be, advance, verbatim, edit };
  };

  it('the TTL boundary: one millisecond short of the TTL is still cached; exactly the TTL reloads', async () => {
    const { be, advance, verbatim } = setup({ [SRC]: 'v1', [IDX]: 'v1' });
    await verbatim();
    expect(be.reads).toHaveLength(2);
    advance(NODE_SOURCES_CACHE_TTL_MS - 1);
    await verbatim();
    expect(be.reads).toHaveLength(2);
    advance(1);
    await verbatim();
    expect(be.reads).toHaveLength(4);
  });

  it('both versions must be equal to keep: the same versions keep the parsed content; a changed source_index version OR a changed sources-index version rebuilds', async () => {
    const kept = setup({ [SRC]: 'v1', [IDX]: 'v1' });
    expect(await kept.verbatim()).toBe('old');
    kept.edit(); kept.advance(NODE_SOURCES_CACHE_TTL_MS);
    expect(await kept.verbatim()).toBe('old'); // same versions: kept, the edited content is not parsed

    const srcChanged = setup({ [SRC]: 'v1', [IDX]: 'v1' });
    await srcChanged.verbatim();
    srcChanged.edit(); srcChanged.be.versions[SRC] = 'v2'; srcChanged.advance(NODE_SOURCES_CACHE_TTL_MS);
    expect(await srcChanged.verbatim()).toBe('new');

    const idxChanged = setup({ [SRC]: 'v1', [IDX]: 'v1' });
    await idxChanged.verbatim();
    idxChanged.edit(); idxChanged.be.versions[IDX] = 'v2'; idxChanged.advance(NODE_SOURCES_CACHE_TTL_MS);
    expect(await idxChanged.verbatim()).toBe('new'); // the sources-index version alone forces the rebuild
  });

  it('an empty version (a file with no version, or one of the two) always rebuilds', async () => {
    for (const versions of [{ [SRC]: '', [IDX]: '' }, { [SRC]: 'v1', [IDX]: '' }, { [SRC]: '', [IDX]: 'v1' }]) {
      clearNodeSourcesCacheForTests();
      const s = setup(versions);
      expect(await s.verbatim()).toBe('old');
      s.edit(); s.advance(NODE_SOURCES_CACHE_TTL_MS);
      expect(await s.verbatim(), JSON.stringify(versions)).toBe('new');
    }
  });

  it('a kept entry renews its clock: after a keep the next TTL window starts at the keep, not at the first load', async () => {
    const { be, advance, verbatim } = setup({ [SRC]: 'v1', [IDX]: 'v1' });
    await verbatim();            // load at t0 (2 reads)
    advance(NODE_SOURCES_CACHE_TTL_MS);
    await verbatim();            // TTL passed: re-read both files, versions equal: kept, clock renewed (4 reads)
    expect(be.reads).toHaveLength(4);
    advance(NODE_SOURCES_CACHE_TTL_MS - 1);
    await verbatim();            // inside the renewed window: no read. A clock left at t0 would reload here.
    expect(be.reads).toHaveLength(4);
  });
});

describe('group 9: the markdown snapshot is mojibake-repaired', () => {
  it('a snapshot stored as UTF-8-read-as-cp437 comes back repaired, not raw', async () => {
    clearDuplicateOfMemoForTests();
    const S = `${A}/sources`;
    const raw = 'x\n---\nItΓÇÖs here';
    const be = { readFile: vi.fn(async (p: string) => (p === `${S}/d1/snapshot.md` ? raw : null)), readFileWithVersion: vi.fn(async (p: string) => (p === `${S}/d1/snapshot.md` ? { content: raw, version: 'v' } : null)) };
    const r = await resolveSourceDocumentFor({ backend: be, ctx: a } as TopicReadScope, 'd1');
    expect(r).toEqual({ available: true, type: 'markdown', content: 'x\n---\nIt’s here' });
  });
});
