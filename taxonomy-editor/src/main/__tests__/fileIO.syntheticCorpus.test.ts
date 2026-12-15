// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2192 (t/1971 slice 3): characterisation of the synthetic corpus file names in fileIO.ts. Which prefixes name a corpus
// (corpus_<prefix>.json, embeddings_<prefix>.npy, index_<prefix>.json) is pinned by OUTPUT, so the test passes before and after
// the prefixes move to the topic context. Throwaway data root, like fileIO.topicFileMap.test.ts; lib/npy is faked so no .npy
// fixture is needed.

import fs from 'fs';
import path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const root = `${base}/syntheticcorpus-${process.pid}-${Date.now()}`;
  process.env.AI_TRIAD_DATA_ROOT = root;
  return { root, extracted: [] as string[] };
});
const tfs = guardedFs(H.root); // t/2240: every fixture write and delete is refused outside this test's temp root

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));
vi.mock('../../../../lib/npy.js', () => ({
  parseNpy: (): unknown => ({}),
  extractNodeVectors: (_parsed: unknown, _index: unknown, pov: string): Record<string, { pov: string; vectors: number[][] }> => {
    H.extracted.push(pov);
    return { [`${pov}-node`]: { pov, vectors: [[1]] } };
  },
}));

import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../../../../lib/topic/index.js';
import { getActiveTaxonomyDirPath, loadSyntheticCorpus, setActiveTaxonomyDir, loadSyntheticEmbeddings } from '../fileIO.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

let synth: string;
const put = (name: string, body: string): void => { tfs.mkdirSync(synth, { recursive: true }); tfs.writeFileSync(path.join(synth, name), body); };

beforeEach(() => {
  const dir = getActiveTaxonomyDirPath();
  tfs.rmSync(dir, { recursive: true, force: true });
  synth = path.join(dir, 'synthetic');
  H.extracted = [];
});
afterAll(() => { tfs.rmSync(H.root, { recursive: true, force: true }); });

describe('loadSyntheticCorpus: one corpus file per camp prefix (t/2192 characterisation)', () => {
  it.each(['acc', 'saf', 'skp'])('%s reads synthetic/corpus_%s.json', (prefix) => {
    put(`corpus_${prefix}.json`, JSON.stringify({ marker: prefix }));
    expect(loadSyntheticCorpus(BUILTIN_AI_CONTEXT, prefix)).toEqual({ marker: prefix });
  });

  it('a prefix whose file is absent gives null', () => {
    tfs.mkdirSync(synth, { recursive: true });
    expect(loadSyntheticCorpus(BUILTIN_AI_CONTEXT, 'acc')).toBeNull();
  });

  it.each(['accelerationist', 'cc', 'zzz', '', 'constructor', '__proto__'])('%j is not a camp prefix: null, even with a file of that name', (name) => {
    put(`corpus_${name}.json`, JSON.stringify({ marker: name }));
    expect(loadSyntheticCorpus(BUILTIN_AI_CONTEXT, name)).toBeNull();
  });
});

describe('loadSyntheticEmbeddings: one vector file pair per camp prefix (t/2192 characterisation)', () => {
  it('no files at all gives null', () => {
    expect(loadSyntheticEmbeddings(BUILTIN_AI_CONTEXT)).toBeNull();
  });

  it('each prefix with both its .npy and its index contributes, in declared order; one file alone does not', () => {
    put('embeddings_acc.npy', 'x'); put('index_acc.json', '{}');
    put('embeddings_saf.npy', 'x'); // no index_saf.json
    put('embeddings_skp.npy', 'x'); put('index_skp.json', '{}');
    put('embeddings_zzz.npy', 'x'); put('index_zzz.json', '{}'); // not a camp prefix
    const out = loadSyntheticEmbeddings(BUILTIN_AI_CONTEXT);
    expect(H.extracted).toEqual(['acc', 'skp']);
    expect(Object.keys(out ?? {})).toEqual(['acc-node', 'skp-node']);
  });
});

describe('the synthetic file names follow the topic context (t/2192)', () => {
  const swapped = createTopicContext({
    ...BUILTIN_AI_MANIFEST, camps: [{ ...BUILTIN_AI_MANIFEST.camps[0], prefix: 'xyz' }, BUILTIN_AI_MANIFEST.camps[1]],
  } as unknown as TopicManifest, { packRoot: '<test>' });

  it('the corpus is named by the context prefix: xyz reads, the built-in acc and the dropped skp do not', () => {
    put('corpus_xyz.json', JSON.stringify({ marker: 'xyz' }));
    put('corpus_acc.json', JSON.stringify({ marker: 'acc' }));
    put('corpus_skp.json', JSON.stringify({ marker: 'skp' }));
    expect(loadSyntheticCorpus(swapped, 'xyz')).toEqual({ marker: 'xyz' });
    expect(loadSyntheticCorpus(swapped, 'acc')).toBeNull();
    expect(loadSyntheticCorpus(swapped, 'skp')).toBeNull();
  });

  it('the vectors are read for the context prefixes only, and a cached result for another context is not reused', () => {
    for (const p of ['acc', 'xyz', 'saf', 'skp']) { put(`embeddings_${p}.npy`, 'x'); put(`index_${p}.json`, '{}'); }
    // The cache is per data dir and per prefix set (module state shared with the tests above), so each context below is a miss.
    expect(Object.keys(loadSyntheticEmbeddings(swapped) ?? {})).toEqual(['xyz-node', 'saf-node']);
    expect(H.extracted).toEqual(['xyz', 'saf']);
    H.extracted = [];
    expect(Object.keys(loadSyntheticEmbeddings(BUILTIN_AI_CONTEXT) ?? {})).toEqual(['acc-node', 'saf-node', 'skp-node']);
    expect(H.extracted).toEqual(['acc', 'saf', 'skp']);
  });
});

describe('loadSyntheticEmbeddings caches per data dir and prefix set (t/2192, CI gate survivors on line 396)', () => {
  const other = createTopicContext({
    ...BUILTIN_AI_MANIFEST, camps: [{ ...BUILTIN_AI_MANIFEST.camps[0], prefix: 'qrs' }, BUILTIN_AI_MANIFEST.camps[1]],
  } as unknown as TopicManifest, { packRoot: '<test>' });

  it('a second call with the same context reads no file again (the files are gone and the result is the same object)', () => {
    for (const p of ['qrs', 'saf']) { put(`embeddings_${p}.npy`, 'x'); put(`index_${p}.json`, '{}'); }
    const first = loadSyntheticEmbeddings(other);
    expect(Object.keys(first ?? {})).toEqual(['qrs-node', 'saf-node']);
    H.extracted = [];
    tfs.rmSync(synth, { recursive: true, force: true });
    expect(loadSyntheticEmbeddings(other)).toBe(first);
    expect(H.extracted).toEqual([]);
  });
});

describe('loadSyntheticEmbeddings: more camps than the built-in three, and a different data dir (t/2192, Quality p/128#43)', () => {
  const fourCamps = createTopicContext({
    ...BUILTIN_AI_MANIFEST,
    camps: [...BUILTIN_AI_MANIFEST.camps, { ...BUILTIN_AI_MANIFEST.camps[0], key: 'fourth', prefix: 'ddd', taxonomyFile: 'fourth.json', persona: 'personas/fourth.soul.json', color: '#123456' }],
  } as unknown as TopicManifest, { packRoot: '<test>' });

  it('every camp of the context contributes, not just the first three', () => {
    for (const p of ['acc', 'saf', 'skp', 'ddd']) { put(`embeddings_${p}.npy`, 'x'); put(`index_${p}.json`, '{}'); }
    expect(Object.keys(loadSyntheticEmbeddings(fourCamps) ?? {})).toEqual(['acc-node', 'saf-node', 'skp-node', 'ddd-node']);
    expect(H.extracted).toEqual(['acc', 'saf', 'skp', 'ddd']);
    expect(loadSyntheticCorpus(fourCamps, 'ddd')).toBeNull();
    put('corpus_ddd.json', JSON.stringify({ marker: 'ddd' }));
    expect(loadSyntheticCorpus(fourCamps, 'ddd')).toEqual({ marker: 'ddd' });
  });

  it('the same context on another taxonomy directory does not hit the cache of the first', () => {
    const first = getActiveTaxonomyDirPath();
    const otherName = 'other-taxonomy-dir';
    const other = path.join(path.dirname(first), otherName);
    try {
      for (const p of ['acc', 'saf']) { put(`embeddings_${p}.npy`, 'x'); put(`index_${p}.json`, '{}'); }
      const a = loadSyntheticEmbeddings(BUILTIN_AI_CONTEXT);
      expect(Object.keys(a ?? {})).toEqual(['acc-node', 'saf-node']);
      tfs.mkdirSync(path.join(other, 'synthetic'), { recursive: true });
      for (const p of ['skp']) { tfs.writeFileSync(path.join(other, 'synthetic', `embeddings_${p}.npy`), 'x'); tfs.writeFileSync(path.join(other, 'synthetic', `index_${p}.json`), '{}'); }
      setActiveTaxonomyDir(otherName);
      H.extracted = [];
      const b = loadSyntheticEmbeddings(BUILTIN_AI_CONTEXT);
      expect(Object.keys(b ?? {})).toEqual(['skp-node']);
      expect(H.extracted).toEqual(['skp']);
    } finally {
      setActiveTaxonomyDir(path.basename(first));
      tfs.rmSync(other, { recursive: true, force: true });
    }
  });
});
