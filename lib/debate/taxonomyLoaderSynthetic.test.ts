// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: writes its own temp .aitriad.json and data folder; the AI data is not read

// t/2063 (RefactorerComplex's gate, p/396#14): the synthetic-corpus loaders (embeddings_<prefix>.npy + index_<prefix>.json, corpus_<prefix>.json) were not
// exercised with files present. This loads a taxonomy WITH them and pins the merged vectors, the statements, what is skipped, and that the prefixes come
// from the topic context.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import { loadTaxonomy, loadTaxonomyIn } from './taxonomyLoader.js';

let root: string;
let taxDir: string;
let stderr: string[];
const savedEnv = process.env.AI_TRIAD_DATA_ROOT;

const node = (id: string) => ({ id, category: 'Beliefs', label: id, description: id, parent_id: null, children: [], situation_refs: [] });
const syn = (file: string) => path.join(taxDir, 'synthetic', file);

/** A numpy v1 file of float32 rows: header padded so the data starts on a 64-byte boundary, as numpy writes it. */
function npy(rows: number[][]): Buffer {
  const cols = rows[0].length;
  let header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${rows.length}, ${cols}), }`;
  const pad = 64 - ((10 + header.length + 1) % 64);
  header = header + ' '.repeat(pad === 64 ? 0 : pad) + '\n';
  const head = Buffer.alloc(10);
  head[0] = 0x93; head.write('NUMPY', 1, 'ascii'); head[6] = 1; head[7] = 0; head.writeUInt16LE(header.length, 8);
  const data = Buffer.alloc(rows.length * cols * 4);
  rows.forEach((r, i) => r.forEach((v, j) => data.writeFloatLE(v, (i * cols + j) * 4)));
  return Buffer.concat([head, Buffer.from(header, 'ascii'), data]);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'taxload-syn-'));
  const dataDir = path.join(root, 'data');
  taxDir = path.join(dataDir, 'taxonomy', 'Origin');
  fs.mkdirSync(path.join(taxDir, 'synthetic'), { recursive: true });
  fs.writeFileSync(path.join(root, '.aitriad.json'), JSON.stringify({ data_root: dataDir, taxonomy_dir: 'taxonomy/Origin', conflicts_dir: 'conflicts', debates_dir: 'debates' }));
  delete process.env.AI_TRIAD_DATA_ROOT;
  stderr = [];
  vi.spyOn(process.stderr, 'write').mockImplementation(((x: string | Uint8Array) => { stderr.push(String(x)); return true; }) as never);
  fs.writeFileSync(path.join(taxDir, 'accelerationist.json'), JSON.stringify({ nodes: [node('acc-beliefs-001'), node('acc-beliefs-002')] }));
  fs.writeFileSync(path.join(taxDir, 'embeddings.json'), JSON.stringify({ nodes: { 'acc-beliefs-001': { pov: 'acc', vector: [9, 9] } } }));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
  if (savedEnv === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = savedEnv;
});

describe('synthetic embeddings (embeddings_<prefix>.npy + index_<prefix>.json)', () => {
  it('a node already in embeddings.json gets its vectors replaced by the synthetic rows; a node that is not there is added with its first row as the vector', () => {
    fs.writeFileSync(syn('embeddings_acc.npy'), npy([[1, 2], [3, 4], [5, 6], [7, 8]]));
    fs.writeFileSync(syn('index_acc.json'), JSON.stringify({ 'acc-beliefs-001': { start: 0, count: 2 }, 'acc-beliefs-002': { start: 2, count: 2 } }));
    const t = loadTaxonomy(root);
    expect(t.embeddings['acc-beliefs-001']).toEqual({ pov: 'acc', vector: [9, 9], vectors: [[1, 2], [3, 4]] });
    expect(t.embeddings['acc-beliefs-002']).toEqual({ pov: 'acc', vector: [5, 6], vectors: [[5, 6], [7, 8]] });
  });
  it('an entry with no rows is skipped', () => {
    fs.writeFileSync(syn('embeddings_acc.npy'), npy([[1, 2]]));
    fs.writeFileSync(syn('index_acc.json'), JSON.stringify({ 'acc-beliefs-002': { start: 0, count: 0 } }));
    expect(loadTaxonomy(root).embeddings['acc-beliefs-002']).toBeUndefined();
  });
  it('a camp with only one of the two files (npy without index, index without npy) is skipped, and the other camps still load', () => {
    fs.writeFileSync(syn('embeddings_saf.npy'), npy([[7, 8]]));                                  // saf: npy only
    fs.writeFileSync(syn('index_skp.json'), JSON.stringify({ 'skp-beliefs-001': { start: 0, count: 1 } })); // skp: index only
    fs.writeFileSync(syn('embeddings_acc.npy'), npy([[1, 2]]));
    fs.writeFileSync(syn('index_acc.json'), JSON.stringify({ 'acc-beliefs-002': { start: 0, count: 1 } }));
    const t = loadTaxonomy(root);
    expect(Object.keys(t.embeddings).sort()).toEqual(['acc-beliefs-001', 'acc-beliefs-002']);
    // a camp with a half-present pair is skipped quietly: no 'File not found' warning for the missing index of saf or the missing npy of skp
    expect(stderr.filter(l => /index_saf|embeddings_skp/.test(l))).toEqual([]);
  });
});

describe('synthetic statements (corpus_<prefix>.json)', () => {
  it('are grouped by node in file order, pruned entries skipped, row i of a node\'s statements matching row i of its vectors', () => {
    fs.writeFileSync(syn('corpus_acc.json'), JSON.stringify({ entries: [
      { node_id: 'acc-beliefs-001', statement: 'one' }, { node_id: 'acc-beliefs-001', statement: 'dropped', pruned: true }, { node_id: 'acc-beliefs-001', statement: 'two' },
    ] }));
    fs.writeFileSync(syn('embeddings_acc.npy'), npy([[1, 2], [3, 4]]));
    fs.writeFileSync(syn('index_acc.json'), JSON.stringify({ 'acc-beliefs-001': { start: 0, count: 2 } }));
    const t = loadTaxonomy(root);
    expect(t.syntheticStatements).toEqual({ 'acc-beliefs-001': ['one', 'two'] });
    expect(t.embeddings['acc-beliefs-001'].vectors).toHaveLength(t.syntheticStatements!['acc-beliefs-001'].length);
  });
  it('a missing corpus file adds nothing', () => {
    expect(loadTaxonomy(root).syntheticStatements).toEqual({});
  });
});

describe('the synthetic prefixes come from the context', () => {
  function otherTopic() {
    const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
    m.camps = [{ ...m.camps[0], key: 'pro', prefix: 'pr', label: 'Pro', taxonomyFile: 'pro.json', persona: 'personas/pro.soul.json' }] as unknown as TopicManifest['camps'];
    return createTopicContext(m, { packRoot: '<syn-test>' });
  }
  it('with a camp prefixed "pr", embeddings_pr / index_pr / corpus_pr are read and the built-in prefix files are not', () => {
    fs.writeFileSync(path.join(taxDir, 'pro.json'), JSON.stringify({ nodes: [node('pr-beliefs-001')] }));
    fs.writeFileSync(syn('embeddings_pr.npy'), npy([[1, 1]]));
    fs.writeFileSync(syn('index_pr.json'), JSON.stringify({ 'pr-beliefs-001': { start: 0, count: 1 } }));
    fs.writeFileSync(syn('corpus_pr.json'), JSON.stringify({ entries: [{ node_id: 'pr-beliefs-001', statement: 'pro statement' }] }));
    fs.writeFileSync(syn('embeddings_acc.npy'), npy([[2, 2]]));
    fs.writeFileSync(syn('index_acc.json'), JSON.stringify({ 'acc-beliefs-001': { start: 0, count: 1 } }));
    fs.writeFileSync(syn('corpus_acc.json'), JSON.stringify({ entries: [{ node_id: 'acc-beliefs-001', statement: 'built-in prefix, not read' }] }));
    const t = loadTaxonomyIn(otherTopic(), root);
    expect(t.embeddings['pr-beliefs-001']).toEqual({ pov: 'pr', vector: [1, 1], vectors: [[1, 1]] });
    expect(t.embeddings['acc-beliefs-001']).toEqual({ pov: 'acc', vector: [9, 9] }); // untouched base entry: the acc synthetic file was not merged
    expect(t.syntheticStatements).toEqual({ 'pr-beliefs-001': ['pro statement'] });
  });
});
